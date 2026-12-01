import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractSocketConnectionHandler, AbstractSocketController, Controller, type IServerSocket } from "@clairejs/server";

import { EVENTS_CHANNEL } from "common";

import { SocketRegistryService } from "../../services/realtime/realtime-event-service";
import { SessionScope, type TokenPayload } from "../../services/session-service";

//-- a console's socket belongs to its signed-in user (computers and agents don't connect here)
const consoleUser = (socket: IServerSocket) => {
    const principal = socket.getAuthInfo() as TokenPayload | undefined;
    return principal?.scope === SessionScope.CONSOLE ? principal.id : undefined;
};

@Register()
export class SocketConnectionHandler extends AbstractSocketConnectionHandler {
    constructor(
        private readonly logger: AbstractLogger,
        private readonly registry: SocketRegistryService,
    ) {
        super();
    }

    async onSocketConnect(socket: IServerSocket): Promise<void> {
        const userId = consoleUser(socket);
        if (userId) await this.registry.add(userId, socket.getId());
    }

    async onSocketDisconnect(socket: IServerSocket): Promise<void> {
        const userId = consoleUser(socket);
        if (userId) await this.registry.remove(userId, socket.getId());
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
