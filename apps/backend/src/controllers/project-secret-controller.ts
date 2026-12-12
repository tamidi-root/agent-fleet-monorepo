import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Del, Get, type HttpRequest, Params, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";

import {
    ActivityObjectType,
    ProjectSecretInfo,
    ProjectSecretListResponse,
    ProjectSecretParam,
    RealtimeEventType,
    Role,
    RuntimeOkResponse,
    RuntimeProjectSecretsResponse,
    RuntimeRemoveProjectSecretBody,
    RuntimeSetProjectSecretBody,
    SaveProjectSecretBody,
} from "common";

import { Emits, SignalsConfig } from "../helpers/realtime-emits";
import { ActivityService } from "../services/activity-service";
import { AgentLoopService } from "../services/agent-loop-service";
import { ProjectSecretService } from "../services/project-secret-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

//-- A project's secrets (design/project-secrets-plan.md). The tenant owner keeps them on the project's Secrets tab; the
//-- secretary sets and removes them on the tenant owner's word (its runtime checks who asked). Values come sealed: for
//-- the tenant key from the browser (key sync widens them to the readers), or for the tenant key and the readers from
//-- the secretary's computer. Every change tells the company's agents to read their config.
@Controller()
export class ProjectSecretController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly secrets: ProjectSecretService,
        private readonly activityService: ActivityService,
        private readonly loop: AgentLoopService,
    ) {
        super(db);
    }

    private async requireOwner(req: HttpRequest) {
        const member = await this.tenantService.requireMember(req);
        if (member.user.id !== member.tenant.ownerId) throw Errors.ACCESS_DENIED("The tenant owner keeps a project's secrets");
        return member;
    }

    //-- the console -------------------------------------------------------------------------------------------------

    @Get("/project/:id/secrets")
    @ApiResponse(ProjectSecretListResponse)
    async list(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.requireOwner(req);
        const response: ProjectSecretListResponse = { secrets: await this.secrets.list(tenant.id, id) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/project/:id/secrets")
    @SignalsConfig("tenant")
    @Emits([RealtimeEventType.KEY_SYNC])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectSecretInfo)
    async add(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: SaveProjectSecretBody) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const saved = await this.secrets.set(tenant.id, id, body, user.id, {}, tx);
        await this.activityService.log({ tenantId: tenant.id, projectId: id, verb: "added the secret", object: saved.name, objectType: ActivityObjectType.PROJECT, objectId: id, actor: user.email, actorUserId: user.id }, tx);
        return ResponseBuilder.json((await this.secrets.list(tenant.id, id, tx)).find((secret) => secret.id === saved.id)).get();
    }

    @Put("/project/:id/secrets/:secretId")
    @SignalsConfig("tenant")
    @Emits([RealtimeEventType.KEY_SYNC])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectSecretInfo)
    async update(@Raw() req: HttpRequest, @Params() { id, secretId }: ProjectSecretParam, @Body() body: SaveProjectSecretBody) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const saved = await this.secrets.set(tenant.id, id, body, user.id, { secretId }, tx);
        await this.activityService.log({ tenantId: tenant.id, projectId: id, verb: "changed the secret", object: saved.name, objectType: ActivityObjectType.PROJECT, objectId: id, actor: user.email, actorUserId: user.id }, tx);
        return ResponseBuilder.json((await this.secrets.list(tenant.id, id, tx)).find((secret) => secret.id === saved.id)).get();
    }

    @Del("/project/:id/secrets/:secretId")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ProjectSecretListResponse)
    async remove(@Raw() req: HttpRequest, @Params() { id, secretId }: ProjectSecretParam) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const removed = await this.secrets.remove(tenant.id, id, secretId, tx);
        await this.activityService.log({ tenantId: tenant.id, projectId: id, verb: "removed the secret", object: removed.name, objectType: ActivityObjectType.PROJECT, objectId: id, actor: user.email, actorUserId: user.id }, tx);
        const response: ProjectSecretListResponse = { secrets: await this.secrets.list(tenant.id, id, tx) };
        return ResponseBuilder.json(response).get();
    }

    //-- the runtime -------------------------------------------------------------------------------------------------

    //-- the secrets this agent reads, with their values (the secretary: every project's, and each project's agents)
    @Get("/agent-runtime/project-secrets")
    @ApiResponse(RuntimeProjectSecretsResponse)
    async runtimeList(@Raw() req: HttpRequest) {
        const { agent, tenant } = await this.loop.caller(req);
        return ResponseBuilder.json(await this.secrets.forAgent(tenant.id, agent)).get();
    }

    @Put("/agent-runtime/project-secrets")
    @SignalsConfig("caller")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeOkResponse)
    async runtimeSet(@Raw() req: HttpRequest, @Body() body: RuntimeSetProjectSecretBody) {
        const { agent, tenant } = await this.loop.caller(req);
        if (agent.role !== Role.SECRETARY) throw Errors.ACCESS_DENIED("Only the secretary sets a project's secrets");
        const tx = await this.getCurrentTransaction();
        const saved = await this.secrets.set(tenant.id, body.projectId, body, agent.id, { upsert: true }, tx);
        await this.activityService.log({ tenantId: tenant.id, agentId: agent.id, projectId: body.projectId, verb: "set the secret", object: saved.name, objectType: ActivityObjectType.PROJECT, objectId: body.projectId, actor: agent.name }, tx);
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/project-secrets/remove")
    @SignalsConfig("caller")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeOkResponse)
    async runtimeRemove(@Raw() req: HttpRequest, @Body() body: RuntimeRemoveProjectSecretBody) {
        const { agent, tenant } = await this.loop.caller(req);
        if (agent.role !== Role.SECRETARY) throw Errors.ACCESS_DENIED("Only the secretary removes a project's secrets");
        const tx = await this.getCurrentTransaction();
        const removed = await this.secrets.removeByName(tenant.id, body.projectId, body.name, tx);
        await this.activityService.log({ tenantId: tenant.id, agentId: agent.id, projectId: body.projectId, verb: "removed the secret", object: removed.name, objectType: ActivityObjectType.PROJECT, objectId: body.projectId, actor: agent.name }, tx);
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }
}
