import { AbstractSocketController, Controller, type IServerSocket } from "@clairejs/server";

import { BROWSER_CHANNEL, type BrowserMessage } from "common";

import { BrowserSessionService } from "../../services/browser-session-service";

//-- Remote control of an agent's browser (common/browser-session.ts): an agent and a console join, and each message goes
//-- to the other side of its session only (never broadcast on the channel).
@Controller()
export class BrowserSocketController extends AbstractSocketController {
    constructor(private readonly sessions: BrowserSessionService) {
        super();
    }

    getChannelName(): string {
        return BROWSER_CHANNEL;
    }

    async onMessage(socket: IServerSocket, message: unknown): Promise<boolean> {
        await this.sessions.onMessage(socket, message as BrowserMessage);
        return false;
    }
}
