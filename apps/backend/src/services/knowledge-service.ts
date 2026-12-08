import { randomBytes } from "node:crypto";

import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    Computer,
    KNOWLEDGE_FILE_KEY,
    KNOWLEDGE_FILE_OVERHEAD,
    KNOWLEDGE_INVALID_RESULT_TRIES,
    KNOWLEDGE_LIMIT_DEFAULTS,
    KNOWLEDGE_LIMIT_KEYS,
    KNOWLEDGE_RETRYABLE,
    type KnowledgeClaim,
    type KnowledgeEntry,
    KnowledgeFailure,
    type KnowledgeFileBody,
    type KnowledgeFileInfo,
    KnowledgeItem,
    type KnowledgeLimits,
    type KnowledgeListResponse,
    type KnowledgeProcessing,
    KnowledgeState,
    knowledgeSizeLimit,
    knowledgeTextKey,
    Project,
    RealtimeEventType,
    Role,
    type RuntimeKnowledgeResponse,
    type RuntimeKnowledgeStates,
    type SaveKnowledgeBody,
    type Tenant,
    User,
} from "common";

import { Errors } from "../utils/errors";
import type { AgentCaller } from "./agent-loop-service";
import { AgentKeyService } from "./agent-key-service";
import { MemoryLayerService } from "./memory-layer-service";
import { MemoryStorageService } from "./memory-storage-service";
import { clearable, readsProject, writesProject } from "./project-service";
import { RealtimeEventService } from "./realtime/realtime-event-service";
import { SystemSettingService } from "./system-setting-service";

//-- the folder of knowledge files and kept texts in the company's storage (beside the layers and the agents' folders)
export const KNOWLEDGE_FOLDER = "knowledge";
//-- a claim lasts this long unless renewed
export const CLAIM_MS = 5 * 60_000;
//-- an agent whose computer was seen this recently is working
export const WORKING_MS = 15 * 60_000;
//-- a project's item waits this long for its PM before the secretary may take it
export const PM_FIRST_MS = 10 * 60_000;
//-- a failure that may pass is tried again after this, doubled each time, at most RETRY_MAX_MS
const RETRY_MS = 2 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;

type Member = Pick<Agent, "id" | "role" | "status" | "computerId">;
type ItemProject = Pick<Project, "id" | "name" | "pmId" | "engineerIds">;

//-- what processing fields an item gets back to on a change: pending, nobody on it, no failure
const pendingAgain = (now: number) =>
    clearable<KnowledgeItem>({ state: KnowledgeState.PENDING, pendingSince: now, claimedBy: null, claimedAt: null, claimedUntil: null, failure: null, failureLimit: null, failures: null, retryAt: null });

//-- Knowledge (docs/shared-memory-plan.md): the company's (no project), read by every agent, and each project's, read by
//-- its members and the secretary. The owner writes any in the console; agents write through the runtime: the secretary
//-- anywhere, a PM in its own projects. Content is sealed by its writer; key sync adds the readers it misses.
//-- Every change makes an item PENDING again; one agent that may process it (the company's: a secretary; a project's: its
//-- PM, else a secretary) claims it, extracts it on its computer and commits the whole result to the item's layer as one
//-- batch, or fails it with a reason. The platform never reads an item: it keeps the states, the claim and the order.
@Register()
export class KnowledgeService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly agentKeys: AgentKeyService,
        private readonly realtime: RealtimeEventService,
        private readonly layers: MemoryLayerService,
        private readonly storage: MemoryStorageService,
        private readonly settings: SystemSettingService,
    ) {
        super(db);
    }

    private async names(tenantId: string, ids: (string | undefined)[], tx?: ITransaction) {
        const wanted = [...new Set(ids.filter((id): id is string => !!id))];
        if (!wanted.length) return new Map<string, string>();
        const [users, agents] = await Promise.all([
            this.db.use(User, tx).getByIds(wanted, { projection: ["id", "displayName", "email"] }).catch(() => []),
            this.db.use(Agent, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _in: { id: wanted } }] }, { projection: ["id", "name"] }),
        ]);
        return new Map<string, string>([...users.map((user): [string, string] => [user.id, user.displayName || user.email || ""]), ...agents.map((agent): [string, string] => [agent.id, agent.name])]);
    }

    //-- the knowledge file limits, as the platform admin set them
    async limits(): Promise<KnowledgeLimits> {
        const settings = await this.settings.getSettings();
        return Object.fromEntries(KNOWLEDGE_LIMIT_KEYS.map((key) => [key, settings?.[key] || KNOWLEDGE_LIMIT_DEFAULTS[key]])) as unknown as KnowledgeLimits;
    }

    //-- who can process what now --------------------------------------------------------------------------------------

    private async world(tenantId: string, tx?: ITransaction) {
        const [agents, projects, computers] = await Promise.all([
            this.db.use(Agent, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "role", "status", "computerId"] }),
            this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "pmId", "engineerIds"] }),
            this.db.use(Computer, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "lastSeenAt"] }),
        ]);
        const now = Date.now();
        const members = agents.filter((agent) => agent.status !== AgentStatus.DELETED);
        const working = (member: Member) => !!member.computerId && computers.some((computer) => computer.id === member.computerId && (computer.lastSeenAt || 0) >= now - WORKING_MS);
        return { members, projects, working, now };
    }

    //-- The agents that may process an item now: the company's, any secretary whose computer is working; a project's, its
    //-- PM, and the secretaries when the PM can't (none, its computer not working, or the item pending a while unclaimed).
    //-- None: the item waits.
    private processors(world: Awaited<ReturnType<KnowledgeService["world"]>>, item: Pick<KnowledgeItem, "projectId" | "pendingSince">) {
        const secretaries = world.members.filter((member) => member.role === Role.SECRETARY && world.working(member));
        if (!item.projectId) return secretaries;
        const project = world.projects.find((candidate) => candidate.id === item.projectId);
        const pm = project?.pmId ? world.members.find((member) => member.id === project.pmId && world.working(member)) : undefined;
        if (!pm) return secretaries;
        return (item.pendingSince || 0) <= world.now - PM_FIRST_MS ? [pm, ...secretaries] : [pm];
    }

    //-- whether an item is to be processed now (by whoever may): new or changed, a claim that ended, a failure to retry,
    //-- or a removal whose entries must be retired
    private due(item: KnowledgeItem, now: number) {
        const state = item.state ?? KnowledgeState.PENDING;
        if (state === KnowledgeState.PENDING || state === KnowledgeState.REMOVING) return !item.claimedUntil || item.claimedUntil < now;
        if (state === KnowledgeState.PROCESSING) return (item.claimedUntil || 0) < now;
        if (state === KnowledgeState.FAILED) return !!item.retryAt && item.retryAt <= now;
        return false;
    }

    private processing(item: KnowledgeItem, world: Awaited<ReturnType<KnowledgeService["world"]>>, names: Map<string, string>): KnowledgeProcessing {
        let state = item.state ?? KnowledgeState.PENDING;
        if (state === KnowledgeState.PROCESSING && (item.claimedUntil || 0) < world.now) state = KnowledgeState.PENDING;
        if (state === KnowledgeState.PENDING && !this.processors(world, item).length) state = KnowledgeState.WAITING;
        const claimedBy = state === KnowledgeState.PROCESSING && item.claimedBy ? names.get(item.claimedBy) : undefined;
        const processedBy = item.processedBy && names.get(item.processedBy);
        return {
            version: item.version || 1,
            state,
            ...(claimedBy && { claimedBy, claimedAt: item.claimedAt }),
            ...(processedBy && { processedBy, processedById: item.processedBy }),
            ...(item.processedAt && { processedAt: item.processedAt }),
            ...(item.processedVersion && { processedVersion: item.processedVersion }),
            ...(item.processedLayer && { processedLayer: item.processedLayer }),
            ...(state === KnowledgeState.FAILED && item.failure && { failure: item.failure }),
            ...(state === KnowledgeState.FAILED && item.failureLimit && { failureLimit: item.failureLimit }),
            ...(state === KnowledgeState.FAILED && item.retryAt && { retryAt: item.retryAt }),
        };
    }

    private fileOf(item: KnowledgeItem): KnowledgeFileInfo | undefined {
        return item.fileKey && item.fileGroup ? { objectKey: item.fileKey, group: item.fileGroup, size: item.fileSize || 0 } : undefined;
    }

    //-- the console ----------------------------------------------------------------------------------------------------

    //-- the console's list, with the keys of every agent that may have written an item (checked in the browser); an item
    //-- being removed is gone from it
    async list(tenantId: string, tx?: ITransaction): Promise<KnowledgeListResponse> {
        const [records, world, limits] = await Promise.all([
            this.db.use(KnowledgeItem, tx).getRecords({ _eq: { tenantId } }, { order: [{ lastModified: "desc" }] }),
            this.world(tenantId, tx),
            this.limits(),
        ]);
        const items = records.filter((item) => item.state !== KnowledgeState.REMOVING);
        const names = await this.names(tenantId, items.flatMap((item) => [item.addedBy, item.updatedBy, item.claimedBy, item.processedBy]), tx);
        const entry = (item: KnowledgeItem): KnowledgeEntry => {
            const project = item.projectId ? world.projects.find((candidate) => candidate.id === item.projectId) : undefined;
            const addedBy = item.addedBy && names.get(item.addedBy);
            const updatedBy = item.updatedBy && names.get(item.updatedBy);
            const file = this.fileOf(item);
            return {
                id: item.id,
                kind: item.kind,
                content: item.content,
                createdAt: item.createdAt,
                updatedAt: item.lastModified || item.createdAt,
                processing: this.processing(item, world, names),
                ...(file && { file }),
                ...(project && { projectId: project.id, projectName: project.name }),
                ...(addedBy && { addedBy, addedById: item.addedBy }),
                ...(updatedBy && { updatedBy, updatedById: item.updatedBy }),
            };
        };
        const keys = (await Promise.all([...new Set(items.flatMap((item) => [item.addedBy, item.updatedBy]).filter((id): id is string => !!id))].map((id) => this.agentKeys.writersOf(tenantId, id, tx)))).flat();
        return {
            company: items.filter((item) => !item.projectId).map(entry),
            //-- a project's knowledge goes with the project
            projects: items.filter((item) => item.projectId && world.projects.some((project) => project.id === item.projectId)).map(entry),
            keys,
            limits,
        };
    }

    private async requireProject(tenantId: string, projectId: string, tx?: ITransaction) {
        const project = await this.db.use(Project, tx).getById(projectId).catch(() => undefined);
        if (!project || project.tenantId !== tenantId) throw Errors.NOT_FOUND("Project not found");
        return project;
    }

    private async requireItem(tenantId: string, id: string, tx?: ITransaction) {
        const item = await this.db.use(KnowledgeItem, tx).getById(id).catch(() => undefined);
        if (!item || item.tenantId !== tenantId || item.state === KnowledgeState.REMOVING) throw Errors.NOT_FOUND("Knowledge not found");
        return item;
    }

    private async changed(tenantId: string, tx?: ITransaction, keys = true) {
        //-- the console's list, and key sync (new content is sealed for some readers; the owner's browser adds the rest)
        await this.realtime.publish(tenantId, RealtimeEventType.KNOWLEDGE, { tx });
        if (keys) await this.realtime.publish(tenantId, RealtimeEventType.KEY_SYNC, { tx });
    }

    //-- a file item's file: one this platform handed out a link for, within its type's limit
    private async checkFile(file: KnowledgeFileInfo) {
        if (!KNOWLEDGE_FILE_KEY.test(file.objectKey)) throw Errors.BAD_USER_INPUT("Not a knowledge file");
        const limit = knowledgeSizeLimit(await this.limits(), file.group);
        if (file.size > limit.bytes + KNOWLEDGE_FILE_OVERHEAD) throw Errors.BAD_USER_INPUT(`Over the limit for its type (${limit.key})`);
    }

    //-- A link to upload one encrypted knowledge file, refused over its type's limit (the content stays sealed: this checks
    //-- its size, signed into the link so the upload can't be larger).
    async fileUpload(tenant: Tenant, body: KnowledgeFileBody) {
        const objectKey = `files/${randomBytes(18).toString("base64url")}`;
        await this.checkFile({ objectKey, group: body.group, size: body.size });
        const target = await this.layers.target(tenant);
        if (!target) throw Errors.MEMORY_NOT_READY("The company's storage isn't working");
        const { url, expiresAt } = await this.storage.presign(target, KNOWLEDGE_FOLDER, "PUT", objectKey, body.size);
        return { objectKey, url, expiresAt };
    }

    //-- Add (no id) or change an item, as `by` (a user in the console, or an agent allowed to). Every change makes it
    //-- pending again under a new version: a claim for the old one can no longer commit.
    async save(tenantId: string, by: string, body: SaveKnowledgeBody, id?: string, tx?: ITransaction) {
        if (body.projectId) await this.requireProject(tenantId, body.projectId, tx);
        if (body.file) await this.checkFile(body.file);
        const target = body.projectId ? { projectId: body.projectId } : {};
        const file = clearable<KnowledgeItem>({ fileKey: body.file?.objectKey ?? null, fileGroup: body.file?.group ?? null, fileSize: body.file?.size ?? null });
        const now = Date.now();
        let saved: KnowledgeItem;
        if (id) {
            const item = await this.requireItem(tenantId, id, tx);
            const update = { ...clearable<KnowledgeItem>({ projectId: body.projectId ?? null }), kind: body.kind, content: body.content, updatedBy: by, version: (item.version || 1) + 1, ...file, ...pendingAgain(now) };
            await this.db.use(KnowledgeItem, tx).updateById(item.id, update);
            saved = { ...item, projectId: body.projectId, kind: body.kind, content: body.content, updatedBy: by };
        } else {
            saved = await this.db.use(KnowledgeItem, tx).createOne({
                tenantId,
                ...target,
                kind: body.kind,
                content: body.content,
                addedBy: by,
                updatedBy: by,
                version: 1,
                state: KnowledgeState.PENDING,
                pendingSince: now,
                ...(body.file && { fileKey: body.file.objectKey, fileGroup: body.file.group, fileSize: body.file.size }),
            });
        }
        await this.changed(tenantId, tx);
        return saved;
    }

    //-- process an unchanged item again (the tenant owner's "Process again")
    async reprocess(tenantId: string, id: string, tx?: ITransaction) {
        const item = await this.requireItem(tenantId, id, tx);
        await this.db.use(KnowledgeItem, tx).updateById(item.id, { version: (item.version || 1) + 1, ...pendingAgain(Date.now()) });
        await this.changed(tenantId, tx, false);
    }

    //-- An item removed: gone at once if nothing of it is in a layer; else REMOVING, until an agent retires its entries
    //-- (only an agent can write the layer), then deleted. Hidden in the console meanwhile.
    async remove(tenantId: string, id: string, tx?: ITransaction) {
        const item = await this.requireItem(tenantId, id, tx);
        if (!item.processedVersion && item.state !== KnowledgeState.PROCESSING) {
            await this.db.use(KnowledgeItem, tx).deleteById(item.id);
        } else {
            await this.db.use(KnowledgeItem, tx).updateById(item.id, { version: (item.version || 1) + 1, ...pendingAgain(Date.now()), state: KnowledgeState.REMOVING });
        }
        await this.changed(tenantId, tx, false);
    }

    //-- agents ---------------------------------------------------------------------------------------------------------

    private async agentWorld(tenantId: string, agent: Pick<Agent, "id" | "role">, tx?: ITransaction) {
        const projects = await this.db.use(Project, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "pmId", "engineerIds"] });
        return { reads: projects.filter((project) => readsProject(project, agent)), writes: projects.filter((project) => writesProject(project, agent)) };
    }

    private readable(items: KnowledgeItem[], reads: ItemProject[]) {
        const readable = new Set(reads.map((project) => project.id));
        return items.filter((item) => !item.projectId || readable.has(item.projectId));
    }

    //-- what an agent reads, where it may write, and what it should process now
    async forAgent(tenantId: string, agent: Pick<Agent, "id" | "role">, tx?: ITransaction): Promise<RuntimeKnowledgeResponse> {
        const [{ reads, writes }, world, all, limits] = await Promise.all([
            this.agentWorld(tenantId, agent, tx),
            this.world(tenantId, tx),
            this.db.use(KnowledgeItem, tx).getRecords({ _eq: { tenantId } }, { order: [{ lastModified: "desc" }] }),
            this.limits(),
        ]);
        const items = this.readable(all, reads);
        const names = await this.names(tenantId, items.flatMap((item) => [item.addedBy, item.claimedBy, item.processedBy]), tx);
        return {
            items: items.map((item) => {
                const addedBy = item.addedBy && names.get(item.addedBy);
                const file = this.fileOf(item);
                return {
                    id: item.id,
                    kind: item.kind,
                    content: item.content,
                    updatedAt: item.lastModified || item.createdAt,
                    processing: this.processing(item, world, names),
                    process: this.due(item, world.now) && this.processors(world, item).some((member) => member.id === agent.id),
                    ...(file && { file }),
                    ...(item.projectId && { projectId: item.projectId }),
                    ...(addedBy && { addedBy }),
                };
            }),
            writesCompany: agent.role === Role.SECRETARY,
            writesProjects: writes.map((project) => project.id),
            limits,
        };
    }

    //-- list_knowledge: the knowledge an agent reads, with where each item is in its processing (names stay sealed)
    async statesFor(tenantId: string, agent: Pick<Agent, "id" | "role">, onlyProject?: string, tx?: ITransaction): Promise<RuntimeKnowledgeStates> {
        const [{ reads }, world, all] = await Promise.all([this.agentWorld(tenantId, agent, tx), this.world(tenantId, tx), this.db.use(KnowledgeItem, tx).getRecords({ _eq: { tenantId } }, { order: [{ lastModified: "desc" }] })]);
        const items = this.readable(all, reads).filter((item) => item.state !== KnowledgeState.REMOVING && (!onlyProject || !item.projectId || item.projectId === onlyProject));
        const names = await this.names(tenantId, items.flatMap((item) => [item.claimedBy, item.processedBy]), tx);
        return {
            items: items.map((item) => {
                const project = item.projectId ? world.projects.find((candidate) => candidate.id === item.projectId) : undefined;
                return {
                    id: item.id,
                    kind: item.kind,
                    content: item.content,
                    type: item.fileGroup || "text",
                    processing: this.processing(item, world, names),
                    ...(project && { projectId: project.id, projectName: project.name }),
                };
            }),
        };
    }

    //-- an agent's write: company knowledge by the secretary, a project's by the secretary or its PM
    async saveAsAgent(tenantId: string, agent: Pick<Agent, "id" | "role" | "status">, body: SaveKnowledgeBody, id?: string, tx?: ITransaction) {
        if (agent.status === AgentStatus.DELETED) throw Errors.ACCESS_DENIED();
        const { writes } = await this.agentWorld(tenantId, agent, tx);
        const allowed = (projectId?: string) => (projectId ? writes.some((project) => project.id === projectId) : agent.role === Role.SECRETARY);
        if (!allowed(body.projectId)) throw Errors.ACCESS_DENIED(body.projectId ? "Only the secretary and the project's PM write its knowledge" : "Only the secretary writes company knowledge");
        if (id) {
            const item = await this.requireItem(tenantId, id, tx);
            if (!allowed(item.projectId)) throw Errors.ACCESS_DENIED("You can't change that knowledge");
        }
        return await this.save(tenantId, agent.id, body, id, tx);
    }

    //-- a link to upload a file, for an agent that writes knowledge somewhere
    async fileUploadAsAgent(caller: AgentCaller, body: KnowledgeFileBody) {
        const { writes } = await this.agentWorld(caller.tenant.id, caller.agent);
        if (caller.agent.role !== Role.SECRETARY && !writes.length) throw Errors.ACCESS_DENIED("You don't write knowledge");
        return await this.fileUpload(caller.tenant, body);
    }

    //-- processing ------------------------------------------------------------------------------------------------------

    private async requireReadable(caller: AgentCaller, id: string) {
        const item = await this.db.use(KnowledgeItem).getById(id).catch(() => undefined);
        if (!item || item.tenantId !== caller.tenant.id) throw Errors.NOT_FOUND("Knowledge not found");
        const { reads } = await this.agentWorld(caller.tenant.id, caller.agent);
        if (!this.readable([item], reads).length) throw Errors.NOT_FOUND("Knowledge not found");
        return item;
    }

    //-- Takes an item to process, for its current version, if this agent may process it and it is due. One agent at a
    //-- time: the claim is taken only if the item is still as it was read.
    async claim(caller: AgentCaller, id: string, version: number): Promise<KnowledgeClaim> {
        const item = await this.requireReadable(caller, id);
        const world = await this.world(caller.tenant.id);
        if ((item.version || 1) !== version) throw Errors.MEMORY_MANIFEST_CHANGED("The item changed: read it again");
        if (!this.due(item, world.now)) throw Errors.MEMORY_MANIFEST_CHANGED("It is being processed, or already was");
        if (!this.processors(world, item).some((member) => member.id === caller.agent.id)) throw Errors.ACCESS_DENIED("Another agent processes it");
        const target = await this.layers.target(caller.tenant);
        if (!target) throw Errors.MEMORY_NOT_READY("The company's storage isn't working");
        const claimedUntil = world.now + CLAIM_MS;
        const taken = await this.db.use(KnowledgeItem).updateOne(
            { _and: [{ _eq: { id: item.id } }, { _eq: { version: item.version } }, { _eq: { state: item.state } }, { _eq: { claimedUntil: item.claimedUntil } }] },
            {
                ...(item.state !== KnowledgeState.REMOVING && { state: KnowledgeState.PROCESSING }),
                ...(item.version === undefined && { version }),
                claimedBy: caller.agent.id,
                claimedAt: world.now,
                claimedUntil,
            },
            ["id"],
        );
        if (!taken) throw Errors.MEMORY_MANIFEST_CHANGED("Another agent took it first");
        const [text, file] = await Promise.all([
            this.storage.presign(target, KNOWLEDGE_FOLDER, "PUT", knowledgeTextKey(item.id, version)),
            item.fileKey && item.state !== KnowledgeState.REMOVING ? this.storage.presign(target, KNOWLEDGE_FOLDER, "GET", item.fileKey) : undefined,
        ]);
        await this.changed(caller.tenant.id, undefined, false);
        return { version, claimedUntil, textUrl: text.url, ...(file && { fileUrl: file.url }) };
    }

    //-- the claim, held for its version by this agent
    private held(caller: AgentCaller, id: string, version: number) {
        return { _and: [{ _eq: { id } }, { _eq: { version } }, { _eq: { claimedBy: caller.agent.id } }, { _in: { state: [KnowledgeState.PROCESSING, KnowledgeState.REMOVING] } }] };
    }

    async renew(caller: AgentCaller, id: string, version: number) {
        const claimedUntil = Date.now() + CLAIM_MS;
        const renewed = await this.db.use(KnowledgeItem).updateOne(this.held(caller, id, version), { claimedUntil }, ["id"]);
        if (!renewed) throw Errors.MEMORY_MANIFEST_CHANGED("The claim is gone: the item changed or another agent has it");
        return { version, claimedUntil };
    }

    //-- The whole result of processing an item, as one batch for its layer: it becomes part of the layer only now, and the
    //-- item is processed (or, being removed, deleted). Refused if the claim is gone (the item changed meanwhile).
    async commit(caller: AgentCaller, id: string, version: number, data: string) {
        const item = await this.requireReadable(caller, id);
        if ((item.version || 1) !== version || item.claimedBy !== caller.agent.id || (item.state !== KnowledgeState.PROCESSING && item.state !== KnowledgeState.REMOVING)) {
            throw Errors.MEMORY_MANIFEST_CHANGED("The claim is gone: the item changed or another agent has it");
        }
        const seq = await this.layers.append(caller, item.projectId, data);
        if (item.state === KnowledgeState.REMOVING) {
            await this.db.use(KnowledgeItem).deleteMany(this.held(caller, id, version));
        } else {
            await this.db.use(KnowledgeItem).updateOne(
                this.held(caller, id, version),
                {
                    ...clearable<KnowledgeItem>({ claimedBy: null, claimedAt: null, claimedUntil: null, failure: null, failureLimit: null, failures: null, retryAt: null, pendingSince: null }),
                    state: KnowledgeState.PROCESSED,
                    processedBy: caller.agent.id,
                    processedAt: Date.now(),
                    processedVersion: version,
                    processedLayer: item.projectId || "company",
                },
                ["id"],
            );
        }
        await this.changed(caller.tenant.id, undefined, false);
        return { seq };
    }

    //-- Processing failed, with its reason: nothing of it reached the layer. A failure that may pass is tried again later.
    async fail(caller: AgentCaller, id: string, version: number, failure: KnowledgeFailure, limit?: string) {
        const item = await this.requireReadable(caller, id);
        if (item.state === KnowledgeState.REMOVING) {
            //-- a removal isn't failed: it is tried again when the claim ends
            await this.db.use(KnowledgeItem).updateOne(this.held(caller, id, version), clearable<KnowledgeItem>({ claimedBy: null, claimedUntil: null }), ["id"]);
            return;
        }
        const failures = (item.failures || 0) + 1;
        const retries = KNOWLEDGE_RETRYABLE.has(failure) && (failure !== KnowledgeFailure.INVALID_RESULT || failures < KNOWLEDGE_INVALID_RESULT_TRIES);
        const failed = await this.db.use(KnowledgeItem).updateOne(
            this.held(caller, id, version),
            {
                ...clearable<KnowledgeItem>({ claimedBy: null, claimedAt: null, claimedUntil: null, failureLimit: null, retryAt: null }),
                state: KnowledgeState.FAILED,
                failure,
                failures,
                ...(failure === KnowledgeFailure.TOO_LARGE && limit && (KNOWLEDGE_LIMIT_KEYS as string[]).includes(limit) && { failureLimit: limit }),
                ...(retries && { retryAt: Date.now() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (failures - 1)) }),
            },
            ["id"],
        );
        if (!failed) throw Errors.MEMORY_MANIFEST_CHANGED("The claim is gone: the item changed or another agent has it");
        await this.changed(caller.tenant.id, undefined, false);
    }

    //-- the kept text of the version processed last (knowledge_read), for an agent that reads the item
    async textUrl(caller: AgentCaller, id: string) {
        const item = await this.requireReadable(caller, id);
        if (!item.processedVersion) throw Errors.NOT_FOUND("It hasn't been processed yet");
        const target = await this.layers.target(caller.tenant);
        if (!target) throw Errors.MEMORY_NOT_READY("The company's storage isn't working");
        const { url } = await this.storage.presign(target, KNOWLEDGE_FOLDER, "GET", knowledgeTextKey(item.id, item.processedVersion));
        return { version: item.processedVersion, url };
    }

    //-- for the agent's config: changes when anything it reads changes
    async versionFor(tenantId: string, agent: Pick<Agent, "id" | "role">, tx?: ITransaction) {
        const { reads } = await this.agentWorld(tenantId, agent, tx);
        const readable = new Set(reads.map((project) => project.id));
        const items = await this.db.use(KnowledgeItem, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "projectId", "lastModified"] });
        const mine = items.filter((item) => !item.projectId || readable.has(item.projectId));
        return `${mine.length}:${Math.max(0, ...mine.map((item) => item.lastModified || 0))}`;
    }
}
