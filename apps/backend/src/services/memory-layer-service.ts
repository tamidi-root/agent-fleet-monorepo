import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentSignalKind,
    AgentStatus,
    type Envelope,
    LAYER_BATCH_MAX,
    LAYER_OP_KEY,
    LAYER_SNAPSHOT_KEY,
    MemoryLayer,
    Project,
    Role,
    type RuntimeMemoryLayer,
    type RuntimeMemoryLayersResponse,
    type ConsoleMemoryLayer,
    type Tenant,
} from "common";

import { Errors } from "../utils/errors";
import { AgentKeyService } from "./agent-key-service";
import type { AgentCaller } from "./agent-loop-service";
import { MemorySettingService } from "./memory-setting-service";
import { MemoryStorageService, type MemoryTarget } from "./memory-storage-service";
import { readsProject, writesProject } from "./project-service";
import { AgentWakeService } from "./realtime/agent-wake-service";

//-- the console lists at most this many ops after the snapshot (a snapshot comes every 500)
const CONSOLE_OPS_MAX = 2000;

//-- a writer that keeps losing the race for the next number gives up after this many tries (and sends the batch again)
const APPEND_TRIES = 5;

type Member = Pick<Agent, "id" | "role" | "status" | "createdAt">;
type LayerProject = Pick<Project, "id" | "pmId" | "engineerIds">;

//-- the folder of a layer under the storage's memory/: beside the agents' own (an agent id is never one of these)
export const layerFolder = (projectId?: string) => (projectId ? `projects/${projectId}` : "company");

const isDuplicate = (err: unknown) => typeof err === "object" && err !== null && "code" in err && (err as { code?: number }).code === 11000;

//-- the company's secretary that writes its layers' snapshots: the first one set up
const firstSecretary = (members: Member[]) =>
    members.filter((member) => member.role === Role.SECRETARY && member.status !== AgentStatus.DELETED).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.id.localeCompare(b.id))[0];

//-- Shared memory layers (docs/shared-memory-plan.md): the company's, read by every agent and written by the secretary;
//-- each project's, read by its team and the secretary and written by its PM and the secretary. They always live in the
//-- company's default storage. The platform never reads them: it numbers each batch of ops (so every reader applies them
//-- in one order), lets only writers add one, hands readers links to what they read, and tells them something is new.
@Register()
export class MemoryLayerService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly settings: MemorySettingService,
        private readonly storage: MemoryStorageService,
        private readonly wake: AgentWakeService,
        private readonly agentKeys: AgentKeyService,
    ) {
        super(db);
    }

    //-- the company's default storage, where every layer lives (whatever each agent's own memory setting is)
    async target(tenant: Tenant, tx?: ITransaction): Promise<MemoryTarget | undefined> {
        return this.settings.targetOf(tenant, await this.settings.defaultOf(tenant, tx));
    }

    private async members(tenantId: string, tx?: ITransaction): Promise<Member[]> {
        const agents = await this.db.use(Agent, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "role", "status", "createdAt"] });
        return agents.filter((agent) => agent.status !== AgentStatus.DELETED);
    }

    //-- what an agent may do with a layer: read it, add to it, write its snapshots; and who reads it
    private access(agent: Pick<Agent, "id" | "role">, members: Member[], project?: LayerProject) {
        const secretary = firstSecretary(members);
        if (!project) {
            return {
                reads: true,
                writes: agent.role === Role.SECRETARY,
                compacts: secretary?.id === agent.id,
                readers: members.map((member) => member.id),
            };
        }
        const pm = project.pmId && members.some((member) => member.id === project.pmId) ? project.pmId : undefined;
        return {
            reads: readsProject(project, agent),
            writes: writesProject(project, agent),
            //-- the project's PM; the secretary while it has none
            compacts: pm ? pm === agent.id : secretary?.id === agent.id,
            readers: members.filter((member) => readsProject(project, member)).map((member) => member.id),
        };
    }

    async forAgent({ agent, tenant }: AgentCaller, tx?: ITransaction): Promise<RuntimeMemoryLayersResponse> {
        const [members, projects, rows, target] = await Promise.all([
            this.members(tenant.id, tx),
            this.db.use(Project, tx).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "pmId", "engineerIds"] }),
            this.db.use(MemoryLayer, tx).getRecords({ _eq: { tenantId: tenant.id } }),
            this.target(tenant, tx),
        ]);
        const layers: RuntimeMemoryLayer[] = [];
        for (const project of [undefined, ...projects]) {
            const access = this.access(agent, members, project);
            if (!access.reads) continue;
            const row = rows.find((record) => (record.projectId || undefined) === project?.id);
            layers.push({
                ...(project && { projectId: project.id }),
                seq: row?.seq || 0,
                ...(row?.key && { key: row.key }),
                ...(row?.snapshotVersion && { snapshotVersion: row.snapshotVersion, snapshotSeq: row.snapshotSeq || 0 }),
                writes: access.writes,
                compacts: access.compacts,
                readers: access.readers,
            });
        }
        return { ready: !!target, layers };
    }

    //-- the layer as this agent may use it; refused when it may not (`need`), or when the storage isn't working
    private async require({ agent, tenant }: AgentCaller, projectId: string | undefined, need: "reads" | "writes" | "compacts", tx?: ITransaction) {
        const project = projectId ? await this.db.use(Project, tx).getOne({ _eq: { id: projectId, tenantId: tenant.id } }, { projection: ["id", "pmId", "engineerIds"] }) : undefined;
        if (projectId && !project) {
            throw Errors.NOT_FOUND("Project not found");
        }
        const members = await this.members(tenant.id, tx);
        const access = this.access(agent, members, project);
        if (!access[need]) {
            throw Errors.ACCESS_DENIED(need === "reads" ? "You don't read that memory" : need === "writes" ? "You don't write that memory" : "Another agent keeps that memory's snapshots");
        }
        const target = await this.target(tenant, tx);
        if (!target) {
            throw Errors.MEMORY_NOT_READY("The company's memory storage isn't working");
        }
        const row = await this.db.use(MemoryLayer, tx).getOne({ _eq: { tenantId: tenant.id, projectId: project?.id } });
        return { project, target, row, readers: access.readers };
    }

    //-- the layer's record, made on first use (two writers at once: the unique index keeps one)
    private async ensure(tenantId: string, projectId: string | undefined, tx?: ITransaction) {
        const existing = await this.db.use(MemoryLayer, tx).getOne({ _eq: { tenantId, projectId } });
        if (existing) return existing;
        try {
            return await this.db.use(MemoryLayer, tx).createOne({ tenantId, ...(projectId && { projectId }), seq: 0 });
        } catch (err) {
            const created = isDuplicate(err) && (await this.db.use(MemoryLayer, tx).getOne({ _eq: { tenantId, projectId } }));
            if (created) return created;
            throw err;
        }
    }

    //-- The layer's key, made by its first writer. Set once: a writer that lost the race gets the stored key back and
    //-- uses that one.
    async setKey(caller: AgentCaller, projectId: string | undefined, key: Envelope, tx?: ITransaction) {
        await this.require(caller, projectId, "writes", tx);
        const row = await this.ensure(caller.tenant.id, projectId, tx);
        if (!row.key) {
            await this.db.use(MemoryLayer, tx).updateOne({ _and: [{ _eq: { id: row.id } }, { _eq: { key: undefined } }] }, { key }, ["id"]);
        }
        const stored = await this.db.use(MemoryLayer, tx).getById(row.id);
        return stored?.key ?? key;
    }

    //-- A batch of ops from a writer: stored as ops/<n>.jsonl, n one more than the last. The object is created only if
    //-- no other writer took n first (a conditional create), then the layer's number moves on to it; readers fetch up to
    //-- the number only, so a batch is never read half-written. Readers are woken.
    async append(caller: AgentCaller, projectId: string | undefined, data: string) {
        if (!data || data.length > LAYER_BATCH_MAX) {
            throw Errors.BAD_USER_INPUT(`A batch is at most ${LAYER_BATCH_MAX} characters`);
        }
        const { target, readers } = await this.require(caller, projectId, "writes");
        let row = await this.ensure(caller.tenant.id, projectId);
        if (!row.key) {
            throw Errors.BAD_USER_INPUT("The layer has no key yet");
        }
        let seq = row.seq + 1;
        for (let attempt = 0; attempt < APPEND_TRIES; attempt++) {
            if (await this.storage.createIfAbsent(target, layerFolder(projectId), `ops/${seq}.jsonl`, data)) {
                await this.db.use(MemoryLayer).updateOne({ _and: [{ _eq: { id: row.id } }, { _lt: { seq } }] }, { seq }, ["id"]);
                await this.signal(readers, caller.agent.id);
                return seq;
            }
            row = (await this.db.use(MemoryLayer).getById(row.id)) ?? row;
            seq = Math.max(row.seq, seq) + 1;
        }
        throw Errors.MEMORY_MANIFEST_CHANGED("Other writers kept adding to this memory: send the batch again");
    }

    //-- links to read the layer's ops and snapshots, up to its number
    async downloadUrls(caller: AgentCaller, projectId: string | undefined, keys: string[]) {
        const { target, row } = await this.require(caller, projectId, "reads");
        const last = row?.seq || 0;
        for (const key of keys) {
            const op = key.match(/^ops\/(\d+)\.jsonl$/);
            if (!(LAYER_OP_KEY.test(key) || LAYER_SNAPSHOT_KEY.test(key)) || (op && Number(op[1]) > last)) {
                throw Errors.BAD_USER_INPUT("Read ops/<n>.jsonl up to the layer's number, or snapshots/v<n>.json");
            }
        }
        return await this.storage.presignMany(target, layerFolder(projectId), "GET", [...new Set(keys)]);
    }

    //-- a link to upload the next snapshot (the agent that keeps the layer's snapshots)
    async snapshotUrl(caller: AgentCaller, projectId: string | undefined, version: number) {
        const { target, row } = await this.require(caller, projectId, "compacts");
        if (!Number.isInteger(version) || version !== (row?.snapshotVersion || 0) + 1) {
            throw Errors.BAD_USER_INPUT("The next snapshot is one more than the current");
        }
        return await this.storage.presign(target, layerFolder(projectId), "PUT", `snapshots/v${version}.json`);
    }

    //-- the uploaded snapshot becomes the current one, unless another moved it on meanwhile
    async snapshotDone(caller: AgentCaller, projectId: string | undefined, version: number, seq: number, tx?: ITransaction) {
        const { row } = await this.require(caller, projectId, "compacts", tx);
        if (!row || !Number.isInteger(seq) || seq < 0 || seq > row.seq || !Number.isInteger(version) || version < 1) {
            throw Errors.BAD_USER_INPUT("A snapshot holds ops up to the layer's number");
        }
        const updated = await this.db
            .use(MemoryLayer, tx)
            .updateOne(
                { _and: [{ _eq: { id: row.id } }, { _or: [{ _eq: { snapshotVersion: undefined } }, { _lt: { snapshotVersion: version } }] }] },
                { snapshotVersion: version, snapshotSeq: seq },
                ["id"],
            );
        if (!updated) {
            throw Errors.MEMORY_MANIFEST_CHANGED("A newer snapshot is already current");
        }
    }

    //-- The tenant owner's view of a layer (the knowledge graph): its key, the latest snapshot and the ops after it, opened
    //-- in the browser with the company key (every layer key is sealed for it).
    async forConsole(tenant: Tenant, projectId?: string): Promise<ConsoleMemoryLayer> {
        if (projectId && !(await this.db.use(Project).getOne({ _eq: { id: projectId, tenantId: tenant.id } }, { projection: ["id"] }))) {
            throw Errors.NOT_FOUND("Project not found");
        }
        const [row, target, members] = await Promise.all([this.db.use(MemoryLayer).getOne({ _eq: { tenantId: tenant.id, projectId } }), this.target(tenant), this.members(tenant.id)]);
        const writers = members.filter((member) => member.role === Role.SECRETARY || member.role === Role.PROJECT_MANAGER);
        const keys = (await Promise.all(writers.map((member) => this.agentKeys.writersOf(tenant.id, member.id)))).flat();
        if (!row || !target || !row.seq) return { seq: row?.seq || 0, ...(row?.key && { key: row.key }), ops: [], truncated: false, keys };
        const after = row.snapshotVersion ? row.snapshotSeq || 0 : 0;
        const last = Math.min(row.seq, after + CONSOLE_OPS_MAX);
        const opKeys = Array.from({ length: Math.max(0, last - after) }, (_, index) => `ops/${after + index + 1}.jsonl`);
        const snapshotKey = row.snapshotVersion ? `snapshots/v${row.snapshotVersion}.json` : undefined;
        const links = await this.storage.presignMany(target, layerFolder(projectId), "GET", [...(snapshotKey ? [snapshotKey] : []), ...opKeys]);
        const snapshot = snapshotKey ? links.find((link) => link.key === snapshotKey) : undefined;
        return {
            seq: row.seq,
            ...(row.key && { key: row.key }),
            ...(snapshot && { snapshot }),
            ops: links.filter((link) => link.key !== snapshotKey),
            truncated: last < row.seq,
            keys,
        };
    }

    //-- a project removed: its layer goes with it (the folder stays in the company's storage, as agents' folders do)
    async removeProject(tenantId: string, projectId: string, tx?: ITransaction) {
        await this.db.use(MemoryLayer, tx).deleteMany({ _eq: { tenantId, projectId } });
    }

    private async signal(readers: string[], except: string) {
        for (const agentId of readers) {
            if (agentId !== except) await this.wake.signal(agentId, AgentSignalKind.MEMORY);
        }
    }
}
