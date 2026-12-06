import { AbstractLogger, getServiceProvider, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractServerSocketManager } from "@clairejs/server";

import { Agent, AGENT_CHANNEL, type AgentSignal, AgentSignalKind, AgentStatus } from "common";

import { SocketRegistryService } from "./realtime-event-service";
import { socketsEnabled } from "./socket-manager-provider";

//-- the registry key of an agent's sockets (beside the users' own: ids never collide with the prefix)
export const agentSocketsKey = (agentId: string) => `agent:${agentId}`;

//-- Tells a running agent, over its wake socket (common/realtime.ts AGENT_CHANNEL), that something waits for it. Best
//-- effort: a signal not sent is caught up by the agent's own polling, so a failure here is only logged.
@Register()
export class AgentWakeService {
    constructor(
        private readonly registry: SocketRegistryService,
        private readonly logger: AbstractLogger,
        private readonly db: AbstractDbAdapter,
    ) {}

    private manager() {
        return socketsEnabled() ? getServiceProvider().getInjector().resolveOptional(AbstractServerSocketManager) : undefined;
    }

    //-- its wake socket is connected (a socket the registry still lists but the platform no longer has is dropped)
    async online(agentId: string) {
        const manager = this.manager();
        if (!manager) return false;
        const key = agentSocketsKey(agentId);
        try {
            for (const socketId of await this.registry.socketsOf(key)) {
                if (await manager.getById(socketId)) return true;
                await this.registry.remove(key, socketId);
            }
        } catch (error) {
            this.logger.warn("agent presence not read", { agentId, error });
        }
        return false;
    }

    async signal(agentId: string, kind: AgentSignalKind) {
        const manager = this.manager();
        if (!manager) return;
        const key = agentSocketsKey(agentId);
        const signal: AgentSignal = { kind };
        try {
            for (const socketId of await this.registry.socketsOf(key)) {
                const socket = await manager.getById(socketId);
                if (!socket) {
                    await this.registry.remove(key, socketId);
                    continue;
                }
                await socket.send(signal, AGENT_CHANNEL).catch((error: unknown) => this.logger.warn("agent signal not sent", { socketId, kind, error }));
            }
        } catch (error) {
            this.logger.warn("agent signal not sent", { agentId, kind, error });
        }
    }

    //-- Something in these agents' config changed (design/chat-socket-plan.md §12): they read it now instead of at their
    //-- next poll. `agentIds`: those agents; `tenantId` alone: all the company's agents; neither: every agent (a platform
    //-- skill). Only connected sockets get it; `except` (the agent that made the change) is left out. Call it after the
    //-- change is committed, or the agent may read the old config.
    async configChanged(target: { tenantId?: string; agentIds?: string[]; except?: string }) {
        if (!this.manager()) return;
        try {
            const ids =
                target.agentIds ??
                (await this.db.use(Agent).getRecords({ _and: [{ _neq: { status: AgentStatus.DELETED } }, ...(target.tenantId ? [{ _eq: { tenantId: target.tenantId } }] : [])] }, { projection: ["id"] })).map(
                    (agent) => agent.id,
                );
            for (const agentId of new Set(ids)) {
                if (agentId !== target.except) await this.signal(agentId, AgentSignalKind.CONFIG);
            }
        } catch (error) {
            this.logger.warn("config change not signalled", { ...target, error });
        }
    }
}
