import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";

import {
    Agent,
    AgentKeyStatus,
    AgentStatus,
    CHAT_OBJECT_KEY,
    CHAT_PAGE_SIZE,
    MESSAGE_FILES_MAX,
    Project,
    ProjectStatus,
    RealtimeEventType,
    RelayMessage,
    Role,
    type SendTeamChatBody,
    type TeamChatHistoryResponse,
    type TeamChatMember,
    TeamChatRead,
    type TeamChatUnreadResponse,
    type Tenant,
    teamThread,
} from "common";

import { Errors } from "../utils/errors";
import { AgentKeyService } from "./agent-key-service";
import { AgentLoopService, messageInfo } from "./agent-loop-service";
import { AgentSpaceService } from "./agent-space-service";
import { isMember } from "./project-service";
import { RealtimeEventService } from "./realtime/realtime-event-service";

//-- off the team, or on the way out: not on any chat
const GONE = [AgentStatus.DEACTIVATING, AgentStatus.DEACTIVATED, AgentStatus.DELETED];
const ROLE_ORDER = [Role.SECRETARY, Role.PROJECT_MANAGER, Role.ENGINEER];
//-- the most messages after a read the unread count looks at (the side panel shows "99+" past it anyway)
const UNREAD_LOOK = 100;

//-- A project's team chat (design/focus-mode-plan.md §4): one relay thread per project. The company's people write from
//-- the console; the agents on it (the secretary, the PM, the engineers) write through relay/send. A message goes to the
//-- agents it @mentions, or else to the PM; everyone on the chat reads all of it. The platform keeps ciphertext only.
@Register()
export class TeamChatService {
    constructor(
        private readonly db: AbstractDbAdapter,
        private readonly loop: AgentLoopService,
        private readonly agentKeys: AgentKeyService,
        private readonly space: AgentSpaceService,
        private readonly realtime: RealtimeEventService,
    ) {}

    //-- the project and who is on its chat now: the secretary (on every project), its PM and its engineers
    async team(tenantId: string, projectId: string, tx?: ITransaction) {
        const project = await this.db.use(Project, tx).getById(projectId).catch(() => undefined);
        if (!project || project.tenantId !== tenantId) throw Errors.NOT_FOUND("Project not found");
        const agents = await this.db.use(Agent, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "role", "status"] });
        const members: TeamChatMember[] = agents
            .filter((agent) => !GONE.includes(agent.status) && (agent.role === Role.SECRETARY || isMember(project, agent.id)))
            .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || a.name.localeCompare(b.name))
            .map((agent) => ({ id: agent.id, name: agent.name, role: agent.role, status: agent.status }));
        return { project, members };
    }

    //-- one page, newest first from `before` (inclusive, as the agent chat); returned oldest first
    async history(tenantId: string, projectId: string, before?: number): Promise<TeamChatHistoryResponse> {
        const { project, members } = await this.team(tenantId, projectId);
        const rows = await this.db
            .use(RelayMessage)
            .getRecords(
                { _and: [{ _eq: { tenantId, threadKey: teamThread(projectId) } }, ...(before ? [{ _lte: { createdAt: before } }] : [])] },
                { order: [{ createdAt: "desc" }], limit: CHAT_PAGE_SIZE + 1 },
            );
        const messages = rows.slice(0, CHAT_PAGE_SIZE).reverse();
        //-- the members' keys (to seal for them) and the keys of whoever wrote on the page (to check what they wrote)
        const agentIds = new Set([...members.map((member) => member.id), ...messages.flatMap((message) => (message.fromAgentId ? [message.fromAgentId] : []))]);
        const keys = (await this.agentKeys.list(tenantId, [AgentKeyStatus.ACTIVE])).filter((key) => agentIds.has(key.agentId));
        return { messages: messages.map(messageInfo), hasMore: rows.length > CHAT_PAGE_SIZE, members, keys, ...(project.teamLastTaggedId && { lastTaggedId: project.teamLastTaggedId }) };
    }

    //-- a person writes: to the agents they mention, or else to the PM
    async send(tenantId: string, userId: string, projectId: string, body: SendTeamChatBody, tx: ITransaction) {
        const { project, members } = await this.team(tenantId, projectId, tx);
        const existing = await this.db.use(RelayMessage, tx).getOne({ _eq: { tenantId, dedupeKey: body.dedupeKey } });
        if (existing) return messageInfo(existing);

        const mentions = [...new Set(body.mentionAgentIds)];
        const outside = mentions.find((id) => !members.some((member) => member.id === id));
        if (outside) throw Errors.BAD_USER_INPUT("Only the agents on this project's chat can be mentioned");
        const pm = members.find((member) => member.id === project.pmId);
        //-- an untagged message follows the last agent tagged on this chat (kept on the project), else the PM
        const lastTagged = members.find((member) => member.id === project.teamLastTaggedId);
        const toAgentIds = mentions.length ? mentions : lastTagged ? [lastTagged.id] : pm ? [pm.id] : [];
        if (!toAgentIds.length) throw Errors.BAD_USER_INPUT("The project has no PM: mention who the message is for");
        const fileKeys = [...new Set(body.fileKeys ?? [])];
        if (fileKeys.length > MESSAGE_FILES_MAX || fileKeys.some((key) => !CHAT_OBJECT_KEY.test(key))) {
            throw Errors.BAD_USER_INPUT(`A message carries at most ${MESSAGE_FILES_MAX} files`);
        }

        const message = await this.db.use(RelayMessage, tx).createOne({
            tenantId,
            threadKey: teamThread(projectId),
            fromUserId: userId,
            toAgentIds,
            ...(mentions.length && { mentionAgentIds: mentions }),
            projectId,
            dedupeKey: body.dedupeKey,
            envelope: body.envelope,
            ...(fileKeys.length && { fileKeys }),
        });
        if (mentions.length) await this.db.use(Project, tx).updateById(projectId, { teamLastTaggedId: mentions[mentions.length - 1] });
        for (const agentId of toAgentIds) await this.loop.deliverMessage(tenantId, agentId, message, tx);
        await this.realtime.publish(tenantId, RealtimeEventType.TEAM_CHAT, { projectId, tx });
        return messageInfo(message);
    }

    //-- a file a person attaches: kept in the folder of the first agent the message goes to (it has a folder; a
    //-- project has none), uploaded before the message is sent
    async uploadLink(tenant: Tenant, projectId: string, agentId: string, objectKey: string) {
        const { members } = await this.team(tenant.id, projectId);
        if (!members.some((member) => member.id === agentId)) throw Errors.BAD_USER_INPUT("Not an agent on this project's chat");
        return await this.space.link(tenant, await this.loop.requireChatAgent(tenant.id, agentId), objectKey, "write");
    }

    //-- a file of a message on this chat: in its writing agent's folder, or (a person's) in the first recipient's
    async fileLink(tenant: Tenant, projectId: string, messageId: string, objectKey: string) {
        const message = await this.db.use(RelayMessage).getById(messageId).catch(() => undefined);
        if (!message || message.tenantId !== tenant.id || message.threadKey !== teamThread(projectId)) throw Errors.NOT_FOUND("Message not found");
        if (!message.fileKeys?.includes(objectKey)) throw Errors.BAD_USER_INPUT("Not a file of this message");
        const folder = message.fromAgentId ?? message.toAgentIds[0];
        return await this.space.link(tenant, await this.loop.requireChatAgent(tenant.id, folder), objectKey, "read");
    }

    //-- the chat is open: read up to now
    async read(tenantId: string, userId: string, projectId: string): Promise<TeamChatUnreadResponse> {
        await this.team(tenantId, projectId);
        const readAt = Date.now();
        const reads = this.db.use(TeamChatRead);
        const existing = await reads.getOne({ _eq: { tenantId, userId, projectId } }, { projection: ["id"] });
        if (existing) {
            await reads.updateById(existing.id, { readAt });
        } else {
            //-- two tabs opening at once: the other's row won, and its time is as good
            await reads.createOne({ tenantId, userId, projectId, readAt }).catch(() => undefined);
        }
        await this.realtime.publish(tenantId, RealtimeEventType.TEAM_CHAT, { projectId });
        return await this.unread(tenantId, userId);
    }

    //-- the agents' messages after the person last read each active project's chat (before a first read: after their
    //-- own last message there, else all)
    async unread(tenantId: string, userId: string): Promise<TeamChatUnreadResponse> {
        const [projects, reads] = await Promise.all([
            this.db.use(Project).getRecords({ _eq: { tenantId, status: ProjectStatus.ACTIVE } }, { projection: ["id"] }),
            this.db.use(TeamChatRead).getRecords({ _eq: { tenantId, userId } }, { projection: ["projectId", "readAt"] }),
        ]);
        const readAt = new Map(reads.map((read) => [read.projectId, read.readAt]));
        const counts = await Promise.all(
            projects.map(async ({ id: projectId }) => {
                const threadKey = teamThread(projectId);
                let since = readAt.get(projectId);
                if (since === undefined) {
                    const own = await this.db.use(RelayMessage).getOne({ _eq: { tenantId, threadKey, fromUserId: userId } }, { projection: ["createdAt"], order: [{ createdAt: "desc" }] });
                    since = own?.createdAt ?? 0;
                }
                const after = await this.db
                    .use(RelayMessage)
                    .getRecords({ _and: [{ _eq: { tenantId, threadKey } }, { _gt: { createdAt: since } }] }, { projection: ["fromAgentId"], limit: UNREAD_LOOK });
                return { projectId, count: after.filter((message) => !!message.fromAgentId).length };
            }),
        );
        return { projects: counts.filter((entry) => entry.count > 0) };
    }
}
