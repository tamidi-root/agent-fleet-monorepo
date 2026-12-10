import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Del, Get, type HttpRequest, Params, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";

import { ActivityObjectType, AgentChannelInfo, AgentChannelListResponse, AgentChannelParam, AgentChannelProvider, CreateAgentChannelBody, RealtimeEventType, UpdateAgentChannelBody } from "common";

import { Emits, SignalsConfig } from "../helpers/realtime-emits";
import { ActivityService } from "../services/activity-service";
import { AgentChannelService } from "../services/agent-channel-service";
import { AgentService } from "../services/agent-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

const PROVIDER_NAMES: Record<AgentChannelProvider, string> = {
    [AgentChannelProvider.SLACK]: "Slack",
    [AgentChannelProvider.LARK]: "Lark",
    [AgentChannelProvider.TELEGRAM]: "Telegram",
    [AgentChannelProvider.GOOGLE_CHAT]: "Google Chat",
};

//-- An agent's own Slack and Lark apps, on its page (design/chat-socket-plan.md §9.2): the owner adds them (sealed in
//-- the browser), chooses their projects, replaces their tokens and removes them; everyone in the company sees them.
@Controller()
export class AgentChannelController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly agentService: AgentService,
        private readonly channels: AgentChannelService,
        private readonly activityService: ActivityService,
    ) {
        super(db);
    }

    private async requireOwner(req: HttpRequest) {
        const member = await this.tenantService.requireMember(req);
        if (member.user.id !== member.tenant.ownerId) throw Errors.ACCESS_DENIED("The company owner sets up an agent's chat apps");
        return member;
    }

    @Get("/agent/:id/channels")
    @ApiResponse(AgentChannelListResponse)
    async list(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const agent = await this.agentService.requireAgent(tenant.id, id);
        const response: AgentChannelListResponse = { channels: await this.channels.list(agent.id) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent/:id/channels")
    @SignalsConfig("agent")
    @Emits([RealtimeEventType.KEY_SYNC, RealtimeEventType.AGENT_CHANNELS], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentChannelInfo)
    async create(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: CreateAgentChannelBody) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        const channel = await this.channels.create(agent, body, tx);
        await this.activityService.log({ tenantId: tenant.id, verb: `added a ${PROVIDER_NAMES[body.provider]} app for`, object: agent.name, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: user.email, actorUserId: user.id }, tx);
        return ResponseBuilder.json(channel).get();
    }

    @Put("/agent/:id/channels/:channelId")
    @SignalsConfig("agent")
    @Emits([RealtimeEventType.KEY_SYNC, RealtimeEventType.AGENT_CHANNELS], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentChannelInfo)
    async update(@Raw() req: HttpRequest, @Params() { id, channelId }: AgentChannelParam, @Body() body: UpdateAgentChannelBody) {
        const { tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        return ResponseBuilder.json(await this.channels.update(agent, channelId, body, tx)).get();
    }

    @Del("/agent/:id/channels/:channelId")
    @SignalsConfig("agent")
    @Emits([RealtimeEventType.AGENT_CHANNELS], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentChannelListResponse)
    async remove(@Raw() req: HttpRequest, @Params() { id, channelId }: AgentChannelParam) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        const removed = (await this.channels.list(agent.id, tx)).find((channel) => channel.id === channelId);
        await this.channels.remove(agent.id, channelId, tx);
        if (removed) {
            await this.activityService.log({ tenantId: tenant.id, verb: `removed a ${PROVIDER_NAMES[removed.provider]} app of`, object: agent.name, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: user.email, actorUserId: user.id }, tx);
        }
        const response: AgentChannelListResponse = { channels: await this.channels.list(agent.id, tx) };
        return ResponseBuilder.json(response).get();
    }
}
