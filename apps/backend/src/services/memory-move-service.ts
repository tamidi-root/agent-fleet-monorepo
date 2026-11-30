import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import { Agent, MemoryMove, MemoryMoveStatus, MemoryProvider, OPEN_MOVE_STATUSES, PLATFORM_MEMORY_REGION, type SettingsMemoryMove, Tenant } from "common";

import { config } from "../config/config";
import { ActivityService } from "./activity-service";
import type { TenantUpdate } from "./company-settings-service";
import { MemoryStorageService } from "./memory-storage-service";

//-- a run may copy for this long; the request that starts a move runs a short one (API Gateway answers in 30s)
export const JOB_RUN_MS = 100_000;
//-- a run right after the AWS stack reports (SNS invocations aren't behind API Gateway)
export const STACK_RUN_MS = 60_000;
export const REQUEST_RUN_MS = 15_000;
const LEASE_SLACK_MS = 30_000;

//-- fields that can be cleared: the ORM clears a field when it is written as null
export type MoveUpdate = { [K in keyof MemoryMove]?: MemoryMove[K] | null };
export const moveUpdate = (update: MoveUpdate) => update as Partial<MemoryMove>;

const isProvider = (value?: string): value is MemoryProvider => Object.values<string>(MemoryProvider).includes(value || "");
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

export const providerLabel = (provider?: string) => (provider === MemoryProvider.PLATFORM ? "Platform storage" : "AWS S3");

//-- Switching a company's storage: every agent folder is copied with that agent's sessions on both sides (each
//-- session still reaches one agent's folder only), then the destination becomes the company's storage. Agents'
//-- memory writes pause meanwhile; they keep working from their local copy and flush afterwards.
@Register()
export class MemoryMoveService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly storage: MemoryStorageService,
        private readonly activityService: ActivityService,
    ) {
        super(db);
    }

    async openMove(tenantId: string) {
        return await this.db.use(MemoryMove).getOne({ _and: [{ _eq: { tenantId } }, { _in: { status: OPEN_MOVE_STATUSES } }] });
    }

    //-- the open move, else the last one (shown until another starts)
    async latest(tenantId: string): Promise<SettingsMemoryMove | undefined> {
        const [move] = await this.db.use(MemoryMove).getRecords({ _eq: { tenantId } }, { order: [{ createdAt: "desc" }], limit: 1 });
        if (!move || move.status === MemoryMoveStatus.CANCELLED || !isProvider(move.fromProvider) || !isProvider(move.toProvider)) {
            return undefined;
        }

        return {
            id: move.id,
            status: move.status,
            fromProvider: move.fromProvider,
            toProvider: move.toProvider,
            toBucket: move.toBucket,
            deleteSource: move.deleteSource,
            agentsDone: Math.min(move.agentIndex, move.agentIds.length),
            agentsTotal: move.agentIds.length,
            copiedObjects: move.copiedObjects,
            copiedBytes: move.copiedBytes,
            error: move.error,
            startedAt: move.createdAt,
            finishedAt: move.finishedAt,
        };
    }

    //-- agents whose memory still exists: everyone not purged after deletion
    async agentIdsOf(tenantId: string) {
        const agents = await this.db.use(Agent).getRecords({ _and: [{ _eq: { tenantId } }, { _eq: { memoryPurgedAt: undefined } }] }, { projection: ["id"], order: [{ createdAt: "asc" }] });
        return agents.map((agent) => agent.id);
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
        const tenant = move && (await this.db.use(Tenant).getById(move.tenantId));
        if (!move || !tenant) {
            return;
        }

        const deadline = now + budgetMs;
        let { agentIndex, cursor, copiedObjects, copiedBytes } = move;

        try {
            const from = this.storage.targetFor(tenant, { provider: move.fromProvider, bucket: move.fromBucket, location: move.fromLocation, principal: move.fromPrincipal });
            const to = this.storage.targetFor(tenant, { provider: move.toProvider, bucket: move.toBucket, location: move.toLocation, principal: move.toPrincipal });
            if (!from || !to) {
                throw new Error("The source or the destination storage can't be reached from this environment");
            }

            while (agentIndex < move.agentIds.length && Date.now() < deadline) {
                const result = await this.storage.copyAgentFolder(from, to, move.agentIds[agentIndex], cursor, deadline);
                copiedObjects += result.copiedObjects;
                copiedBytes += result.copiedBytes;
                cursor = result.done ? undefined : result.cursor;
                agentIndex += result.done ? 1 : 0;
                await this.db.use(MemoryMove).updateById(move.id, moveUpdate({ agentIndex, cursor: cursor ?? null, copiedObjects, copiedBytes }));
            }

            //-- a move cancelled during this run is not switched
            const current = await this.db.use(MemoryMove).getById(move.id, { projection: ["status"] });
            if (agentIndex >= move.agentIds.length && current?.status === MemoryMoveStatus.COPYING) {
                await this.finish({ ...move, agentIndex, copiedObjects, copiedBytes }, tenant);
            }
        } catch (err) {
            const error = messageOf(err);
            this.logger.warn(`Memory move ${move.id} failed: ${error}`);
            await this.db.use(MemoryMove).updateById(move.id, moveUpdate({ status: MemoryMoveStatus.FAILED, error, leaseUntil: null }));
            await this.activityService.log({ tenantId: tenant.id, actor: "Agent Fleet", verb: "could not move memory to", object: providerLabel(move.toProvider) });
            return;
        }

        await this.db.use(MemoryMove).updateById(move.id, moveUpdate({ leaseUntil: null }));
    }

    //-- everything is copied: the destination becomes the company's storage, then the source's copy is deleted
    private async finish(move: MemoryMove, tenant: Tenant) {
        const now = Date.now();
        const toPlatform = move.toProvider === MemoryProvider.PLATFORM;
        const update: TenantUpdate = toPlatform
            ? {
                  memoryProvider: MemoryProvider.PLATFORM,
                  memoryBucket: null,
                  memoryLocation: config.MEMORY_BUCKET_REGION || PLATFORM_MEMORY_REGION,
                  memoryPrincipal: null,
                  memoryExtra: null,
                  memoryStackId: null,
                  memoryConnectionHash: null,
              }
            : {
                  memoryProvider: MemoryProvider.AWS,
                  memoryBucket: move.toBucket,
                  memoryLocation: move.toLocation,
                  memoryPrincipal: move.toPrincipal,
                  memoryExtra: move.toExtra ?? null,
                  memoryStackId: move.toStackId ?? null,
                  memoryConnectionHash: move.toConnectionHash ?? null,
                  memoryUsageBytes: null,
                  memoryUsageAt: null,
              };

        const switched: TenantUpdate = { ...update, memoryVerifiedAt: now, memoryDisconnectedAt: null };
        await this.db.use(Tenant).updateById(tenant.id, switched as Partial<Tenant>);
        await this.db.use(MemoryMove).updateById(move.id, { status: MemoryMoveStatus.DONE, finishedAt: now });
        await this.activityService.log({
            tenantId: tenant.id,
            actor: "Agent Fleet",
            verb: "moved memory to",
            object: (toPlatform ? "Platform storage" : `AWS S3 · ${move.toBucket || ""}`).slice(0, 256),
        });

        //-- only platform storage can be deleted from here: the platform has no delete permission in a tenant's bucket
        if (move.deleteSource && move.fromProvider === MemoryProvider.PLATFORM) {
            try {
                for (const agentId of move.agentIds) {
                    await this.storage.purgePlatformAgent(tenant.id, agentId);
                }
            } catch (err) {
                await this.db.use(MemoryMove).updateById(move.id, { error: `Copied and switched, but deleting platform storage failed: ${messageOf(err)}` });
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
