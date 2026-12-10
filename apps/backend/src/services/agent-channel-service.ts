import { createHash } from "node:crypto";

import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    type Agent,
    AgentChannel,
    type AgentChannelInfo,
    AgentChannelScope,
    AgentChannelStatus,
    type CreateAgentChannelBody,
    Project,
    type ReportAgentChannelBody,
    type UpdateAgentChannelBody,
} from "common";

import { Errors } from "../utils/errors";
import { clearable, readsProject } from "./project-service";

const REF = /^[A-Za-z0-9_-]{16,32}$/;
const MAX_CHANNELS = 20;

type AgentRef = Pick<Agent, "id" | "tenantId" | "role">;

const infoOf = (channel: AgentChannel): AgentChannelInfo => ({
    id: channel.id,
    ref: channel.ref,
    provider: channel.provider,
    scope: channel.scope,
    projectIds: channel.projectIds || [],
    status: channel.status,
    ...(channel.connectedAt && { connectedAt: channel.connectedAt }),
    ...(channel.error && { error: channel.error }),
    ...(channel.handle && { handle: channel.handle }),
    ...(channel.workspace && { workspace: channel.workspace }),
    secret: channel.secret,
    ...(channel.access && { access: channel.access }),
});

//-- An agent's own chat channels (design/chat-socket-plan.md §9, §13): its Slack, Lark, Telegram and Google Chat apps, each for all its projects
//-- or some of them. The platform keeps them sealed and never reads them; the agent's computer listens.
@Register()
export class AgentChannelService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    async list(agentId: string, tx?: ITransaction) {
        const channels = await this.db.use(AgentChannel, tx).getRecords({ _eq: { agentId } });
        return channels.sort((left, right) => left.createdAt - right.createdAt).map(infoOf);
    }

    //-- changes whenever the agent's runtime should fetch its channels again: new readers on a secret or on who may
    //-- write to the bot included (§11.2a: an edited list that didn't move the version would never reach the agent)
    async versionFor(agentId: string) {
        const channels = await this.list(agentId);
        const shape = channels.map((channel) => [
            channel.id,
            channel.scope,
            channel.projectIds,
            channel.secret.nonce,
            channel.secret.wraps.length,
            channel.access?.nonce ?? null,
            channel.access?.wraps.length ?? 0,
        ]);
        return createHash("sha256").update(JSON.stringify(shape)).digest("base64url").slice(0, 16);
    }

    async create(agent: AgentRef, body: CreateAgentChannelBody, tx?: ITransaction) {
        if (!REF.test(body.ref)) throw Errors.BAD_USER_INPUT("A ref is 16–32 base64url characters");
        if (await this.db.use(AgentChannel, tx).getOne({ _eq: { ref: body.ref } }, { projection: ["id"] })) throw Errors.BAD_USER_INPUT("That ref is taken");
        if ((await this.db.use(AgentChannel, tx).getRecords({ _eq: { agentId: agent.id } }, { projection: ["id"] })).length >= MAX_CHANNELS) {
            throw Errors.BAD_USER_INPUT(`An agent has at most ${MAX_CHANNELS} channels`);
        }
        const projectIds = await this.checkProjects(agent, body.scope, body.projectIds, tx);
        const channel = await this.db.use(AgentChannel, tx).createOne({
            tenantId: agent.tenantId,
            agentId: agent.id,
            ref: body.ref,
            provider: body.provider,
            scope: body.scope,
            projectIds,
            status: AgentChannelStatus.PENDING,
            secret: body.secret,
            ...(body.access && { access: body.access }),
        });
        return infoOf(channel);
    }

    async update(agent: AgentRef, channelId: string, body: UpdateAgentChannelBody, tx?: ITransaction) {
        const channel = await this.require(agent.id, channelId, tx);
        const scope = body.scope ?? channel.scope;
        const projectIds = body.scope !== undefined || body.projectIds !== undefined ? await this.checkProjects(agent, scope, body.projectIds ?? channel.projectIds, tx) : channel.projectIds;
        //-- new credentials: the agent's computer connects again and reports
        await this.db.use(AgentChannel, tx).updateById(
            channel.id,
            clearable<AgentChannel>({
                scope,
                projectIds,
                ...(body.secret && { secret: body.secret, status: AgentChannelStatus.PENDING, error: null, handle: null, workspace: null, connectedAt: null }),
                //-- who may write to the bot: applied by the agent's computer without reconnecting
                ...(body.access && { access: body.access }),
            }),
        );
        return infoOf(await this.require(agent.id, channelId, tx));
    }

    async remove(agentId: string, channelId: string, tx?: ITransaction) {
        const channel = await this.require(agentId, channelId, tx);
        await this.db.use(AgentChannel, tx).deleteMany({ _eq: { id: channel.id } });
    }

    //-- the agent's computer: how its connection is (never a credential)
    async report(agentId: string, channelId: string, body: ReportAgentChannelBody) {
        const channel = await this.require(agentId, channelId);
        const connected = body.status === AgentChannelStatus.CONNECTED;
        const error = body.status === AgentChannelStatus.FAILED ? body.error || "failed" : null;
        await this.db.use(AgentChannel).updateById(
            channel.id,
            clearable<AgentChannel>({
                status: body.status,
                ...(connected && channel.status !== AgentChannelStatus.CONNECTED && { connectedAt: Date.now() }),
                error,
                ...(body.handle && { handle: body.handle }),
                ...(body.workspace && { workspace: body.workspace }),
            }),
        );
        return channel.status !== body.status || (channel.error ?? null) !== error || (!!body.handle && body.handle !== channel.handle) || (!!body.workspace && body.workspace !== channel.workspace);
    }

    private async require(agentId: string, channelId: string, tx?: ITransaction) {
        const channel = await this.db
            .use(AgentChannel, tx)
            .getById(channelId)
            .catch(() => undefined);
        if (!channel || channel.agentId !== agentId) throw Errors.NOT_FOUND("Channel not found");
        return channel;
    }

    //-- some of the agent's own projects (a project it leaves later is simply skipped by its computer)
    private async checkProjects(agent: AgentRef, scope: AgentChannelScope, projectIds: string[] | undefined, tx?: ITransaction) {
        if (scope === AgentChannelScope.ALL_PROJECTS) return [];
        const ids = [...new Set(projectIds || [])];
        if (!ids.length) throw Errors.BAD_USER_INPUT("Choose at least one project, or all of them");
        const projects = await this.db.use(Project, tx).getByIds(ids, { projection: ["id", "tenantId", "pmId", "engineerIds"] });
        if (projects.length !== ids.length || projects.some((project) => project.tenantId !== agent.tenantId || !readsProject(project, agent))) {
            throw Errors.BAD_USER_INPUT("Only projects the agent is on");
        }
        return ids;
    }
}
