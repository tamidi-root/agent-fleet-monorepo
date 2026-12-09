import { AbstractLogger, getServiceProvider, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractServerSocketManager, AbstractService, type IServerSocket } from "@clairejs/server";

import {
    BROWSER_CHANNEL,
    BROWSER_SESSION_MAX_MS,
    type BrowserMessage,
    BrowserMessageKind,
    BrowserRole,
    BrowserSession,
    type BrowserSessionInfo,
    BrowserSessionStatus,
    TenantMember,
} from "common";

import { Errors } from "../utils/errors";
import type { AgentCaller } from "./agent-loop-service";
import { socketsEnabled } from "./realtime/socket-manager-provider";
import { SessionScope, type TokenPayload } from "./session-service";

//-- what each side may send the other (the platform passes it on unread)
const AGENT_SENDS: string[] = [BrowserMessageKind.FRAME, BrowserMessageKind.AUDIO, BrowserMessageKind.TABS];
const OWNER_SENDS: string[] = [BrowserMessageKind.INPUT, BrowserMessageKind.SETTINGS, BrowserMessageKind.TAB];

const info = (session: BrowserSession): BrowserSessionInfo => ({
    id: session.id,
    status: session.status,
    expiresAt: session.expiresAt,
    ...(session.endedBy && { endedBy: session.endedBy }),
});

//-- An agent's browser handed over to a person (common/browser-session.ts). The agent opens a session and puts its id and
//-- key in its sealed chat message; both sides join the BROWSER_CHANNEL and the platform passes each message to the other
//-- side's socket, as it is: ciphertext the platform can't open. One open session per agent.
@Register()
export class BrowserSessionService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
    ) {
        super(db);
    }

    private manager() {
        return socketsEnabled() ? getServiceProvider().getInjector().resolveOptional(AbstractServerSocketManager) : undefined;
    }

    async open({ agent, tenant }: AgentCaller) {
        if (!socketsEnabled()) throw Errors.BAD_USER_INPUT("Remote control isn't available here");
        const now = Date.now();
        for (const old of await this.db.use(BrowserSession).getRecords({ _and: [{ _eq: { agentId: agent.id } }, { _in: { status: [BrowserSessionStatus.OPEN, BrowserSessionStatus.LIVE] } }] })) {
            await this.end(old, "agent", now);
        }
        return info(await this.db.use(BrowserSession).createOne({ tenantId: tenant.id, agentId: agent.id, status: BrowserSessionStatus.OPEN, expiresAt: now + BROWSER_SESSION_MAX_MS }));
    }

    async ofAgent({ agent }: AgentCaller, id: string) {
        const session = await this.db.use(BrowserSession).getById(id).catch(() => undefined);
        if (!session || session.agentId !== agent.id) throw Errors.NOT_FOUND("No such session");
        if (session.status !== BrowserSessionStatus.ENDED && session.expiresAt < Date.now()) return info(await this.end(session, "expired"));
        return info(session);
    }

    async endByAgent(caller: AgentCaller, id: string) {
        const session = await this.db.use(BrowserSession).getById(id).catch(() => undefined);
        if (!session || session.agentId !== caller.agent.id) throw Errors.NOT_FOUND("No such session");
        return info(session.status === BrowserSessionStatus.ENDED ? session : await this.end(session, "agent"));
    }

    private async end(session: BrowserSession, by: string, now = Date.now()) {
        if (session.status === BrowserSessionStatus.ENDED) return session;
        const update = { status: BrowserSessionStatus.ENDED, endedAt: now, endedBy: by };
        await this.db.use(BrowserSession).updateById(session.id, update);
        const ended: BrowserSession = { ...session, ...update };
        //-- both sides hear it (a socket already gone is skipped)
        for (const socketId of [session.agentSocketId, session.ownerSocketId]) {
            if (socketId) await this.sendTo(socketId, { session: session.id, kind: BrowserMessageKind.END, reason: by });
        }
        return ended;
    }

    private async sendTo(socketId: string, message: BrowserMessage) {
        const socket = await this.manager()?.getById(socketId);
        await socket?.send(message, BROWSER_CHANNEL).catch((error: unknown) => this.logger.debug("browser message not sent", { socketId, error }));
    }

    //-- the socket's side of a session: the agent itself, or a member of its company (signed in to the console)
    private async roleOf(socket: IServerSocket, session: BrowserSession) {
        const principal = socket.getAuthInfo() as TokenPayload | undefined;
        if (principal?.scope === SessionScope.AGENT && principal.id === session.agentId && principal.tenantId === session.tenantId) return BrowserRole.AGENT;
        if (principal?.scope === SessionScope.CONSOLE && (await this.db.use(TenantMember).getOne({ _eq: { tenantId: session.tenantId, userId: principal.id } }, { projection: ["id"] }))) {
            return BrowserRole.OWNER;
        }
        return undefined;
    }

    //-- a message on the channel: a join, or something for the other side (passed on unread)
    async onMessage(socket: IServerSocket, message: BrowserMessage) {
        if (!message || typeof message.session !== "string" || typeof message.kind !== "string") return;
        const session = await this.db.use(BrowserSession).getById(message.session).catch(() => undefined);
        const refuse = (reason: string) => this.sendTo(socket.getId(), { session: message.session, kind: BrowserMessageKind.END, reason });
        if (!session) return await refuse("unknown");
        if (session.status === BrowserSessionStatus.ENDED) return await refuse(session.endedBy || "ended");
        if (session.expiresAt < Date.now()) return void (await this.end(session, "expired"));

        if (message.kind === BrowserMessageKind.JOIN) {
            const role = await this.roleOf(socket, session);
            if (!role) return await refuse("forbidden");
            const principal = socket.getAuthInfo() as TokenPayload;
            const update =
                role === BrowserRole.AGENT ? { agentSocketId: socket.getId() } : { ownerSocketId: socket.getId(), ownerUserId: principal.id };
            const joined: BrowserSession = { ...session, ...update };
            const live = !!joined.agentSocketId && !!joined.ownerSocketId;
            await this.db.use(BrowserSession).updateById(session.id, { ...update, ...(live && { status: BrowserSessionStatus.LIVE }) });
            await this.sendTo(socket.getId(), { session: session.id, kind: BrowserMessageKind.JOINED, ...(live && { reason: "peer" }) });
            const other = role === BrowserRole.AGENT ? joined.ownerSocketId : joined.agentSocketId;
            if (other) await this.sendTo(other, { session: session.id, kind: BrowserMessageKind.PEER });
            return;
        }

        //-- only the two sockets on it speak; frames and sound go to the owner, input and settings to the agent, an end to the other side
        const from = socket.getId() === session.agentSocketId ? BrowserRole.AGENT : socket.getId() === session.ownerSocketId ? BrowserRole.OWNER : undefined;
        if (!from) return await refuse("not-joined");
        if (message.kind === BrowserMessageKind.END) return void (await this.end(session, from));
        const allowed = (from === BrowserRole.AGENT ? AGENT_SENDS : OWNER_SENDS).includes(message.kind);
        const to = from === BrowserRole.AGENT ? session.ownerSocketId : session.agentSocketId;
        if (!allowed || !to || typeof message.data !== "string" || typeof message.nonce !== "string") return;
        await this.sendTo(to, { session: session.id, kind: message.kind, nonce: message.nonce, data: message.data });
    }
}
