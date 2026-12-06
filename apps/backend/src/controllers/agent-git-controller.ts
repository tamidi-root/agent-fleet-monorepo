import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Del, Get, type HttpRequest, Params, Put, Raw, ResponseBuilder } from "@clairejs/server";

import {
    ActivityObjectType,
    AgentGitKeyInfo,
    AgentGitKeyResponse,
    AgentIdentityListResponse,
    AgentIdentityParam,
    RealtimeEventType,
    Role,
    SetAgentGitKeyBody,
    SetAgentIdentityBody,
    UpdateAgentGitKeyBody,
} from "common";

import { Emits, SignalsConfig } from "../helpers/realtime-emits";
import { ActivityService } from "../services/activity-service";
import { AgentGitKeyService, gitKeyInfo } from "../services/agent-git-key-service";
import { AgentLoopService } from "../services/agent-loop-service";
import { AgentService } from "../services/agent-service";
import { ConnectorService } from "../services/connector-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

//-- An agent's access to the company's code hosts (docs/agent-git-access-plan.md §1): an engineer's one SSH key (git
//-- only), a PM's own identity on a GitHub / Azure DevOps connector (its app or service principal). The tenant owner
//-- makes and seals them in the browser for the tenant key and that agent; everyone in the company sees they are there.
//-- Every change tells the agent on its wake socket to read its config.
@Controller()
export class AgentGitController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly agentService: AgentService,
        private readonly gitKeys: AgentGitKeyService,
        private readonly connectors: ConnectorService,
        private readonly activityService: ActivityService,
        private readonly loop: AgentLoopService,
    ) {
        super(db);
    }

    private async requireOwner(req: HttpRequest) {
        const member = await this.tenantService.requireMember(req);
        if (member.user.id !== member.tenant.ownerId) throw Errors.ACCESS_DENIED("The tenant owner sets up an agent's access to code hosts");
        return member;
    }

    //-- the engineer's SSH key ------------------------------------------------------------------------------------------

    @Get("/agent/:id/git-key")
    @ApiResponse(AgentGitKeyResponse)
    async gitKey(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const agent = await this.agentService.requireAgent(tenant.id, id);
        const key = await this.gitKeys.get(agent.id);
        const response: AgentGitKeyResponse = { key: key ? gitKeyInfo(key) : null };
        return ResponseBuilder.json(response).get();
    }

    //-- made (or made again) in the browser: one per agent; the replaced key's public half stays for the tenant owner to
    //-- remove from their accounts
    @Put("/agent/:id/git-key")
    @SignalsConfig("agent")
    @Emits([RealtimeEventType.KEY_SYNC], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentGitKeyInfo)
    async setGitKey(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: SetAgentGitKeyBody) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        if (agent.role !== Role.ENGINEER) throw Errors.BAD_USER_INPUT("An engineer has a git key (a PM uses its own identity on the host)");
        const key = await this.gitKeys.set(agent, body, tx);
        await this.activityService.log({ tenantId: tenant.id, verb: key.previousPublicKey ? "made a new git key for" : "made a git key for", object: agent.name, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: user.email, actorUserId: user.id }, tx);
        return ResponseBuilder.json(key).get();
    }

    //-- the tenant owner's word: added on GitHub / Azure DevOps, the replaced key removed there
    @Put("/agent/:id/git-key/added")
    @SignalsConfig("agent")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentGitKeyInfo)
    async updateGitKey(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateAgentGitKeyBody) {
        const { tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        return ResponseBuilder.json(await this.gitKeys.update(agent.id, body, tx)).get();
    }

    @Del("/agent/:id/git-key")
    @SignalsConfig("agent")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentGitKeyResponse)
    async removeGitKey(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        await this.gitKeys.remove(agent.id, tx);
        await this.activityService.log({ tenantId: tenant.id, verb: "removed the git key of", object: agent.name, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: user.email, actorUserId: user.id }, tx);
        const response: AgentGitKeyResponse = { key: null };
        return ResponseBuilder.json(response).get();
    }

    //-- the agent's runtime: its own key, never another's
    @Get("/agent-runtime/git-key")
    @ApiResponse(AgentGitKeyResponse)
    async runtimeGitKey(@Raw() req: HttpRequest) {
        const { agent } = await this.loop.caller(req);
        const response: AgentGitKeyResponse = { key: await this.gitKeys.forAgent(agent.id) };
        return ResponseBuilder.json(response).get();
    }

    //-- the PM's identity on a code host ---------------------------------------------------------------------------------

    @Get("/agent/:id/identities")
    @ApiResponse(AgentIdentityListResponse)
    async identities(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const agent = await this.agentService.requireAgent(tenant.id, id);
        const response: AgentIdentityListResponse = { identities: await this.connectors.identities(agent.id) };
        return ResponseBuilder.json(response).get();
    }

    @Put("/agent/:id/identities/:connectorId")
    @SignalsConfig("agent")
    @Emits([RealtimeEventType.KEY_SYNC], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentIdentityListResponse)
    async setIdentity(@Raw() req: HttpRequest, @Params() { id, connectorId }: AgentIdentityParam, @Body() body: SetAgentIdentityBody) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        const connector = await this.connectors.setIdentity(tenant.id, agent, connectorId, body.identity, tx);
        await this.activityService.log({ tenantId: tenant.id, verb: `set the ${connector.name} identity of`, object: agent.name, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: user.email, actorUserId: user.id }, tx);
        const response: AgentIdentityListResponse = { identities: await this.connectors.identities(agent.id, tx) };
        return ResponseBuilder.json(response).get();
    }

    @Del("/agent/:id/identities/:connectorId")
    @SignalsConfig("agent")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentIdentityListResponse)
    async removeIdentity(@Raw() req: HttpRequest, @Params() { id, connectorId }: AgentIdentityParam) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        const connector = await this.connectors.removeIdentity(tenant.id, agent.id, connectorId, tx);
        await this.activityService.log({ tenantId: tenant.id, verb: `removed the ${connector.name} identity of`, object: agent.name, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: user.email, actorUserId: user.id }, tx);
        const response: AgentIdentityListResponse = { identities: await this.connectors.identities(agent.id, tx) };
        return ResponseBuilder.json(response).get();
    }
}
