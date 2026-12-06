import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractSocketConnectionHandler, AbstractSocketController, Controller, type IServerSocket } from "@clairejs/server";

import { AGENT_CHANNEL, EVENTS_CHANNEL, RealtimeEventType } from "common";

import { agentSocketsKey } from "../../services/realtime/agent-wake-service";
import { RealtimeEventService, SocketRegistryService } from "../../services/realtime/realtime-event-service";
import { SessionScope, type TokenPayload } from "../../services/session-service";

//-- whose a socket is, in the registry: a console's belongs to its signed-in user, an agent's wake socket to the agent
//-- (computers don't connect here)
const owner = (socket: IServerSocket) => {
    const principal = socket.getAuthInfo() as TokenPayload | undefined;
    if (principal?.scope === SessionScope.CONSOLE) return principal.id;
    if (principal?.scope === SessionScope.AGENT) return agentSocketsKey(principal.id);
    return undefined;
};

//-- an agent's socket: its company and id, for the consoles to hear it came online or went offline
const agentOf = (socket: IServerSocket) => {
    const principal = socket.getAuthInfo() as TokenPayload | undefined;
    return principal?.scope === SessionScope.AGENT && principal.tenantId ? { agentId: principal.id, tenantId: principal.tenantId } : undefined;
};

@Register()
export class SocketConnectionHandler extends AbstractSocketConnectionHandler {
    constructor(
        private readonly logger: AbstractLogger,
        private readonly registry: SocketRegistryService,
        private readonly realtime: RealtimeEventService,
    ) {
        super();
    }

    async onSocketConnect(socket: IServerSocket): Promise<void> {
        const key = owner(socket);
        if (key) await this.registry.add(key, socket.getId());
        const agent = agentOf(socket);
        if (agent) await this.realtime.publish(agent.tenantId, RealtimeEventType.AGENT_PRESENCE, { agentId: agent.agentId });
    }

    async onSocketDisconnect(socket: IServerSocket): Promise<void> {
        const key = owner(socket);
        if (key) await this.registry.remove(key, socket.getId());
        const agent = agentOf(socket);
        if (agent) await this.realtime.publish(agent.tenantId, RealtimeEventType.AGENT_PRESENCE, { agentId: agent.agentId });
    }

    async onMessage(socket: IServerSocket): Promise<void> {
        this.logger.debug("socket message ignored", socket.getId());
    }
}

//-- The console's live events: every signed-in console joins; the server sends to each member's own sockets
//-- (RealtimeEventService), and nothing a client sends is passed on.
@Controller()
export class EventsSocketController extends AbstractSocketController {
    getChannelName(): string {
        return EVENTS_CHANNEL;
    }

    async onMessage(): Promise<boolean> {
        return false;
    }
}

//-- An agent's wake socket (common/realtime.ts AGENT_CHANNEL): the platform signals the agent (AgentWakeService) to its
//-- own sockets only; nothing a client sends is passed on.
@Controller()
export class AgentSocketController extends AbstractSocketController {
    getChannelName(): string {
        return AGENT_CHANNEL;
    }

    async onMessage(): Promise<boolean> {
        return false;
    }
}
