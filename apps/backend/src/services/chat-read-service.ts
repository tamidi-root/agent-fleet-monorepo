import { Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";

import { Agent, AgentSignalKind, AgentStatus, ChatRead, type ChatUnreadResponse, chatThread, RelayMessage } from "common";

import { AgentWakeService } from "./realtime/agent-wake-service";

//-- What each person hasn't read of their console chats (the red count on the Message button): the agent's messages
//-- after the person last had the chat open. Before the first read is recorded, the agent's messages after the person's
//-- own last one count (they saw the chat up to what they wrote).
@Register()
export class ChatReadService {
    constructor(
        private readonly db: AbstractDbAdapter,
        private readonly wake: AgentWakeService,
    ) {}

    //-- the chat with this agent is open: read up to now; `opened`: it just opened, so the agent gets ready
    async read(tenantId: string, userId: string, agentId: string, opened: boolean): Promise<ChatUnreadResponse> {
        const readAt = Date.now();
        const reads = this.db.use(ChatRead);
        const existing = await reads.getOne({ _eq: { tenantId, userId, agentId } }, { projection: ["id"] });
        if (existing) {
            await reads.updateById(existing.id, { readAt });
        } else {
            //-- two tabs opening at once: the other's row won, and its time is as good
            await reads.createOne({ tenantId, userId, agentId, readAt }).catch(() => undefined);
        }
        if (opened) await this.wake.signal(agentId, AgentSignalKind.WARM);
        return await this.unread(tenantId, userId);
    }

    async unread(tenantId: string, userId: string): Promise<ChatUnreadResponse> {
        const [agents, reads] = await Promise.all([
            this.db.use(Agent).getRecords({ _and: [{ _eq: { tenantId } }, { _neq: { status: AgentStatus.DELETED } }] }, { projection: ["id"] }),
            this.db.use(ChatRead).getRecords({ _eq: { tenantId, userId } }, { projection: ["agentId", "readAt"] }),
        ]);
        const readAt = new Map(reads.map((read) => [read.agentId, read.readAt]));
        const counts = await Promise.all(
            agents.map(async ({ id: agentId }) => {
                const threadKey = chatThread(agentId);
                let since = readAt.get(agentId);
                if (since === undefined) {
                    const own = await this.db.use(RelayMessage).getOne({ _eq: { tenantId, threadKey, fromUserId: userId } }, { projection: ["createdAt"], order: [{ createdAt: "desc" }] });
                    since = own?.createdAt ?? 0;
                }
                const count = await this.db.use(RelayMessage).count({ _and: [{ _eq: { tenantId, threadKey, fromAgentId: agentId } }, { _gt: { createdAt: since } }] });
                return { agentId, count };
            }),
        );
        return { agents: counts.filter((entry) => entry.count > 0) };
    }
}
