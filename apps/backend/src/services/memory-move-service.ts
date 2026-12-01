import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import { ActivityObjectType, Agent, type AgentMemory, type AgentMemoryMove, type AgentMemoryStorage, MemoryMove, MemoryMoveStatus, MemoryProvider, type MemorySetting, MemoryStatus, OPEN_MOVE_STATUSES, RealtimeEventType, Tenant } from "common";

import { RealtimeEventService } from "./realtime/realtime-event-service";
import { embedFieldsOf, embeddingOf, isMemoryProvider, LOCAL_EMBED_FIELDS, sameStorage, statusOf, storageFieldsOf, storageLabel } from "../helpers/memory-setting";
import { Errors } from "../utils/errors";
import { ActivityService } from "./activity-service";
import { MemorySettingService } from "./memory-setting-service";
import { MemoryStorageService } from "./memory-storage-service";

//-- a run may copy for this long; the request that starts a move runs a short one (API Gateway answers in 30s)
export const JOB_RUN_MS = 100_000;
export const REQUEST_RUN_MS = 15_000;
const LEASE_SLACK_MS = 30_000;

//-- fields that can be cleared: the ORM clears a field when it is written as null
export type MoveUpdate = { [K in keyof MemoryMove]?: MemoryMove[K] | null };
export const moveUpdate = (update: MoveUpdate) => update as Partial<MemoryMove>;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

const storageView = (setting?: MemorySetting): AgentMemoryStorage => ({
    provider: isMemoryProvider(setting?.provider) ? setting.provider : undefined,
    ...(setting?.provider === MemoryProvider.AWS && { bucket: setting.bucket }),
    location: setting?.location,
});

//-- Agent → Memory tab: the agent's own memory setting, and moving its memory to the company's default storage.
//-- Activities name the agent as what they are about (objectType / objectId), never as who acted: the owner or the
//-- platform moves memory, and an agent that acted counts as having worked (it could no longer be deleted). The
//-- agent's folder is copied with its own sessions on both sides (each session still reaches that folder only), then
//-- the agent points at a setting with the new storage and its own embedding model. Its memory writes pause meanwhile;
//-- it keeps working from its local copy and flushes afterwards.
@Register()
export class MemoryMoveService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly storage: MemoryStorageService,
        private readonly settings: MemorySettingService,
        private readonly activityService: ActivityService,
        private readonly realtime: RealtimeEventService,
    ) {
        super(db);
    }

    async openMove(agentId: string) {
        return await this.db.use(MemoryMove).getOne({ _and: [{ _eq: { agentId } }, { _in: { status: OPEN_MOVE_STATUSES } }] });
    }

    //-- the open move, else the last one, unless it was cancelled or its notice dismissed
    private async latest(agentId: string): Promise<AgentMemoryMove | undefined> {
        const [move] = await this.db.use(MemoryMove).getRecords({ _eq: { agentId } }, { order: [{ createdAt: "desc" }], limit: 1 });
        if (!move || move.status === MemoryMoveStatus.CANCELLED || move.dismissedAt) {
            return undefined;
        }
        const [from, to] = await Promise.all([this.settings.byId(move.fromSettingId), this.settings.byId(move.toSettingId)]);

        return {
            id: move.id,
            status: move.status,
            from: storageView(from),
            to: storageView(to),
            deleteSource: move.deleteSource,
            copiedObjects: move.copiedObjects,
            copiedBytes: move.copiedBytes,
            error: move.error,
            startedAt: move.createdAt,
            finishedAt: move.finishedAt,
        };
    }

    async agentMemory(tenant: Tenant, agent: Agent): Promise<AgentMemory> {
        const [own, companyDefault, move] = await Promise.all([this.settings.byId(agent.memorySettingId), this.settings.defaultOf(tenant), this.latest(agent.id)]);
        const movable = !!own?.provider && !!companyDefault?.provider && !sameStorage(own, companyDefault) && statusOf(companyDefault) === MemoryStatus.ACTIVE;

        return {
            status: statusOf(own),
            storage: storageView(own),
            ...(movable && { defaultStorage: storageView(companyDefault) }),
            embedding: embeddingOf(own ?? LOCAL_EMBED_FIELDS),
            nodes: agent.memoryNodes,
            bytes: agent.memoryBytes,
            syncedAt: agent.memorySyncedAt,
            move,
        };
    }

    //-- Moves the agent's memory to the company's default storage, which must work. `deleteSource`: delete the copy in
    //-- platform storage once copied (the platform has no delete permission in a company's own bucket).
    async start(tenant: Tenant, agent: Agent, actor: { id: string; email: string }, deleteSource: boolean) {
        const [own, companyDefault] = await Promise.all([this.settings.byId(agent.memorySettingId), this.settings.defaultOf(tenant)]);

        if (!own?.provider || !companyDefault?.provider || sameStorage(own, companyDefault)) {
            throw Errors.BAD_USER_INPUT("This agent's memory is already in the company's storage");
        }
        if (statusOf(companyDefault) !== MemoryStatus.ACTIVE) {
            throw Errors.BAD_USER_INPUT("The company's storage isn't working: test it in Settings → Memory first");
        }
        if (await this.openMove(agent.id)) {
            throw Errors.BAD_USER_INPUT("This agent's memory is already moving");
        }

        const target = this.settings.targetOf(tenant, companyDefault);
        if (!target) {
            throw Errors.MEMORY_UNAVAILABLE("The company's storage can't be reached from this environment");
        }

        const move = await this.db.use(MemoryMove).createOne({
            tenantId: tenant.id,
            agentId: agent.id,
            status: MemoryMoveStatus.COPYING,
            deleteSource: deleteSource && own.provider === MemoryProvider.PLATFORM,
            fromSettingId: own.id,
            toSettingId: companyDefault.id,
            copiedObjects: 0,
            copiedBytes: 0,
        });
        await this.activityService.log({ tenantId: tenant.id, actor: actor.email, actorUserId: actor.id, objectType: ActivityObjectType.AGENT, objectId: agent.id, verb: "started moving memory of", object: `${agent.name} → ${storageLabel(companyDefault)}`.slice(0, 256) });

        await this.run(move.id, REQUEST_RUN_MS);
    }

    async retry(agent: Agent) {
        const move = await this.openMove(agent.id);
        if (move?.status !== MemoryMoveStatus.FAILED) {
            throw Errors.BAD_USER_INPUT("There is no failed move to retry");
        }
        //-- continues from the cursor
        await this.db.use(MemoryMove).updateById(move.id, moveUpdate({ status: MemoryMoveStatus.COPYING, error: null }));
        await this.run(move.id, REQUEST_RUN_MS);
    }

    //-- the agent keeps its storage; whatever was copied stays in the destination
    async cancel(tenant: Tenant, agent: Agent, actor: { id: string; email: string }) {
        const move = await this.openMove(agent.id);
        if (!move) {
            throw Errors.BAD_USER_INPUT("There is no move to cancel");
        }
        await this.db.use(MemoryMove).updateById(move.id, { status: MemoryMoveStatus.CANCELLED, finishedAt: Date.now() });
        await this.activityService.log({ tenantId: tenant.id, actor: actor.email, actorUserId: actor.id, objectType: ActivityObjectType.AGENT, objectId: agent.id, verb: "cancelled moving memory of", object: agent.name });
    }

    //-- the notice of the finished move goes away for good
    async dismiss(agent: Agent) {
        const [move] = await this.db.use(MemoryMove).getRecords({ _eq: { agentId: agent.id } }, { order: [{ createdAt: "desc" }], limit: 1 });
        if (move?.status !== MemoryMoveStatus.DONE) {
            throw Errors.BAD_USER_INPUT("Only a finished move can be dismissed");
        }
        if (!move.dismissedAt) {
            await this.db.use(MemoryMove).updateById(move.id, { dismissedAt: Date.now() });
        }
    }

    //-- one run: claims the move, copies until the budget is spent, saves where it got to
    async run(moveId: string, budgetMs: number) {
        const now = Date.now();
        const claimed = await this.db
            .use(MemoryMove)
            .updateMany(
                { _and: [{ _eq: { id: moveId, status: MemoryMoveStatus.COPYING } }, { _or: [{ _eq: { leaseUntil: undefined } }, { _lt: { leaseUntil: now } }] }] },
                { leaseUntil: now + budgetMs + LEASE_SLACK_MS },
                ["id"],
            );
        if (!claimed?.length) {
            return;
        }

        const move = await this.db.use(MemoryMove).getById(moveId);
        const [tenant, agent] = move ? await Promise.all([this.db.use(Tenant).getById(move.tenantId), this.db.use(Agent).getById(move.agentId)]) : [];
        if (!move || !tenant || !agent) {
            return;
        }

        const deadline = now + budgetMs;
        let { cursor, copiedObjects, copiedBytes } = move;
        const [fromSetting, toSetting] = await Promise.all([this.settings.byId(move.fromSettingId), this.settings.byId(move.toSettingId)]);

        try {
            const from = fromSetting && this.storage.targetFor(tenant, fromSetting);
            const to = toSetting && this.storage.targetFor(tenant, toSetting);
            if (!fromSetting || !toSetting || !from || !to) {
                throw new Error("The source or the destination storage can't be reached from this environment");
            }

            let done = false;
            while (!done && Date.now() < deadline) {
                const result = await this.storage.copyAgentFolder(from, to, agent.id, cursor, deadline);
                copiedObjects += result.copiedObjects;
                copiedBytes += result.copiedBytes;
                cursor = result.cursor;
                done = result.done;
                await this.db.use(MemoryMove).updateById(move.id, moveUpdate({ cursor: cursor ?? null, copiedObjects, copiedBytes }));
                await this.realtime.publish(tenant.id, RealtimeEventType.MEMORY, { agentId: agent.id });
            }

            //-- a move cancelled during this run is not switched
            const current = await this.db.use(MemoryMove).getById(move.id, { projection: ["status"] });
            if (done && current?.status === MemoryMoveStatus.COPYING) {
                await this.finish({ ...move, copiedObjects, copiedBytes }, tenant, agent, fromSetting, toSetting);
            }
        } catch (err) {
            const error = messageOf(err);
            this.logger.warn(`Memory move ${move.id} failed: ${error}`);
            await this.db.use(MemoryMove).updateById(move.id, moveUpdate({ status: MemoryMoveStatus.FAILED, error, leaseUntil: null }));
            await this.realtime.publish(tenant.id, RealtimeEventType.MEMORY, { agentId: agent.id });
            await this.activityService.log({ tenantId: tenant.id, actor: "Agent Fleet", objectType: ActivityObjectType.AGENT, objectId: agent.id, verb: "could not move memory of", object: `${agent.name} → ${storageLabel(toSetting ?? {})}`.slice(0, 256) });
            return;
        }

        await this.db.use(MemoryMove).updateById(move.id, moveUpdate({ leaseUntil: null }));
        await this.realtime.publish(tenant.id, RealtimeEventType.MEMORY, { agentId: agent.id });
    }

    //-- everything is copied: the agent points at the destination storage with its own embedding model, then the copy in
    //-- platform storage is deleted if asked
    private async finish(move: MemoryMove, tenant: Tenant, agent: Agent, from: MemorySetting, to: MemorySetting) {
        const setting = await this.settings.findOrCreate(tenant.id, { ...storageFieldsOf(to), ...embedFieldsOf(from) });
        if (setting.id !== to.id) {
            //-- the same storage as the destination, so the same connection
            await this.settings.updateConnection(setting.id, { stackId: to.stackId, connectionHash: to.connectionHash, verifiedAt: to.verifiedAt, disconnectedAt: to.disconnectedAt });
        }

        await this.db.use(Agent).updateById(agent.id, { memorySettingId: setting.id });
        await this.db.use(MemoryMove).updateById(move.id, { status: MemoryMoveStatus.DONE, finishedAt: Date.now() });
        await this.activityService.log({ tenantId: tenant.id, actor: "Agent Fleet", objectType: ActivityObjectType.AGENT, objectId: agent.id, verb: "moved memory of", object: `${agent.name} → ${storageLabel(to)}`.slice(0, 256) });

        if (move.deleteSource && from.provider === MemoryProvider.PLATFORM) {
            try {
                await this.storage.purgePlatformAgent(tenant.id, agent.id);
            } catch (err) {
                await this.db.use(MemoryMove).updateById(move.id, { error: `Moved, but deleting the copy in platform storage failed: ${messageOf(err)}` });
            }
        }
    }

    //-- the job: every move that is copying gets a run
    async runAll() {
        const moves = await this.db.use(MemoryMove).getRecords({ _eq: { status: MemoryMoveStatus.COPYING } }, { projection: ["id"] });
        for (const move of moves) {
            await this.run(move.id, JOB_RUN_MS / Math.max(1, moves.length));
        }
        return moves.length;
    }
}
