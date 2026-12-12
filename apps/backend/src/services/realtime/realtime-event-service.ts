import { AbstractLogger, getServiceProvider, Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractServerSocketManager } from "@clairejs/server";
import Redis from "ioredis";

import { EVENTS_CHANNEL, type RealtimeEvent, RealtimeEventType, TenantMember } from "common";

import { config } from "../../config/config";
import { redisPrefix } from "../../helpers/redis-namespace";
import { TtlCache } from "../../helpers/ttl-cache";
import { socketsEnabled } from "./socket-manager-provider";

//-- API Gateway closes a connection after 2 hours: no socket in the index can outlive this
const SOCKET_TTL_S = 7200;

//-- Which sockets each signed-in user holds (<ns>:who:<userId>), so an event goes to a company's members' own sockets
//-- and never to everyone on the channel. An accelerator, not the truth: a socket that is gone is dropped when found.
@Register()
export class SocketRegistryService {
    private client?: Redis;

    private redis() {
        this.client ??= new Redis(config.REDIS_SERVER || "", { keyPrefix: redisPrefix("who"), lazyConnect: false, maxRetriesPerRequest: 3 });
        return this.client;
    }

    async add(userId: string, socketId: string) {
        await this.redis().multi().sadd(userId, socketId).expire(userId, SOCKET_TTL_S).exec();
    }

    async remove(userId: string, socketId: string) {
        await this.redis().srem(userId, socketId);
    }

    async socketsOf(userId: string) {
        return await this.redis().smembers(userId);
    }
}

//-- The one place events are sent (best effort: a failed send never fails the write behind it). With a transaction,
//-- the event goes once it is committed, so a console never refetches the state before the change.
@Register()
export class RealtimeEventService {
    //-- a company's members, re-read at most every 30s per company
    private readonly members = new TtlCache<string[]>(30_000);

    constructor(
        private readonly db: AbstractDbAdapter,
        private readonly registry: SocketRegistryService,
        private readonly logger: AbstractLogger,
    ) {}

    private manager() {
        return socketsEnabled() ? getServiceProvider().getInjector().resolveOptional(AbstractServerSocketManager) : undefined;
    }

    async publish(tenantId: string, type: RealtimeEventType, options?: { agentId?: string; fromAgent?: boolean; typing?: boolean; projectId?: string; tx?: ITransaction }) {
        const event: RealtimeEvent = {
            type,
            tenantId,
            ...(options?.agentId && { agentId: options.agentId }),
            ...(options?.fromAgent && { fromAgent: true }),
            ...(options?.typing !== undefined && { typing: options.typing }),
            ...(options?.projectId && { projectId: options.projectId }),
        };
        const tx = options?.tx;
        if (!tx) {
            await this.send(event);
            return;
        }
        //-- after the commit of the transaction this write is in (the outermost one commits it)
        const commit = tx.commit.bind(tx);
        tx.commit = async () => {
            await commit();
            await this.send(event);
        };
    }

    private async send(event: RealtimeEvent) {
        const manager = this.manager();
        if (!manager) return;
        try {
            const userIds = await this.members.get(event.tenantId, async () =>
                (await this.db.use(TenantMember).getRecords({ _eq: { tenantId: event.tenantId } }, { projection: ["userId"] })).map((member) => member.userId),
            );
            for (const userId of userIds) {
                for (const socketId of await this.registry.socketsOf(userId)) {
                    const socket = await manager.getById(socketId);
                    if (!socket) {
                        await this.registry.remove(userId, socketId);
                        continue;
                    }
                    await socket.send(event, EVENTS_CHANNEL).catch((error: unknown) => this.logger.warn("realtime event not sent", { socketId, type: event.type, error }));
                }
            }
        } catch (error) {
            this.logger.warn("realtime event not published", { type: event.type, error });
        }
    }
}
