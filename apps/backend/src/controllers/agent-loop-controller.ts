import { createHash } from "node:crypto";

import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    AiProvider,
    CreateTaskBody,
    InboxLeaseBody,
    InboxLeaseResponse,
    InboxReceiveBody,
    InboxReceiveResponse,
    KnowledgeItem,
    Project,
    ProjectChannel,
    RuntimeProjectsResponse,
    RuntimeProvidersResponse,
    RuntimeSkillsResponse,
    Skill,
    SkillVersion,
    RuntimeConfig,
    RuntimeOkResponse,
    RuntimeStatusBody,
    RuntimeTask,
    SendMessageBody,
    SendMessageResponse,
    TenantKey,
    UpdateTaskBody,
} from "common";

import { AgentLoopService } from "../services/agent-loop-service";
import { AgentService, parseSkillRef } from "../services/agent-service";
import { isMember, ProjectService } from "../services/project-service";

const MAX_SPEND_REPORT_CENTS = 100_000;

//-- The agent loop's API (design/agent-runtime-plan.md §9, §11): config, status, projects, inbox, relay, tasks. One
//-- agent session per call, issued to fleet-host for an agent on its computer.
@Controller()
export class AgentLoopController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly loop: AgentLoopService,
        private readonly agentService: AgentService,
        private readonly projectService: ProjectService,
    ) {
        super(db);
    }

    //-- one versioned document; the runtime compares `version` and applies changes between tasks
    @Get("/agent-runtime/config")
    @ApiResponse(RuntimeConfig)
    async config(@Raw() req: HttpRequest) {
        const { agent, tenant } = await this.loop.caller(req);
        const [roleSkills, providers, key, projects, knowledge, channels] = await Promise.all([
            this.agentService.getRoleSkills(),
            this.db.use(AiProvider).getRecords({ _eq: { tenantId: tenant.id } }),
            this.db.use(TenantKey).getOne({ _eq: { tenantId: tenant.id } }, { projection: ["fingerprint"] }),
            this.db.use(Project).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "name", "pmId", "engineerIds", "lastModified"] }),
            this.db.use(KnowledgeItem).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["projectId", "lastModified"] }),
            this.db.use(ProjectChannel).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["projectId", "lastModified"] }),
        ]);
        const latest = (projectId: string, base: number) =>
            [...knowledge, ...channels].filter((record) => record.projectId === projectId).reduce((max, record) => Math.max(max, record.lastModified || 0), base);

        const body: Omit<RuntimeConfig, "version"> = {
            agentId: agent.id,
            name: agent.name,
            role: agent.role,
            ...(agent.personality && { personality: agent.personality }),
            email: agent.email || "",
            tenantId: tenant.id,
            ...(key && { tenantKeyFingerprint: key.fingerprint }),
            ...(agent.budgetCents !== undefined && { budgetCents: agent.budgetCents }),
            spendCents: agent.spendCents || 0,
            skills: (agent.skills || []).map((ref) => {
                const { skillId, version } = parseSkillRef(ref);
                return { skillId, version, required: roleSkills.required(agent.role).includes(skillId) };
            }),
            providers: providers.map((provider) => ({ type: provider.type, models: provider.models || [], ...(provider.baseUrl && { baseUrl: provider.baseUrl }), hasKey: !!provider.secret })),
            projects: projects
                .filter((project) => isMember(project, agent.id))
                .map((project) => ({ id: project.id, name: project.name, version: latest(project.id, project.lastModified || 0) })),
        };
        const response: RuntimeConfig = { version: createHash("sha256").update(JSON.stringify(body)).digest("base64url").slice(0, 22), ...body };
        return ResponseBuilder.json(response).get();
    }

    //-- the agent's pinned skills with their text (loaded between tasks)
    @Get("/agent-runtime/skills")
    @ApiResponse(RuntimeSkillsResponse)
    async skills(@Raw() req: HttpRequest) {
        const { agent } = await this.loop.caller(req);
        const pins = (agent.skills || []).map(parseSkillRef);
        const roleSkills = await this.agentService.getRoleSkills();
        const [skills, versions] = await Promise.all([
            pins.length ? this.db.use(Skill).getRecords({ _in: { skillId: pins.map((pin) => pin.skillId) } }) : Promise.resolve([]),
            pins.length ? this.db.use(SkillVersion).getRecords({ _in: { skillId: pins.map((pin) => pin.skillId) } }) : Promise.resolve([]),
        ]);
        const response: RuntimeSkillsResponse = {
            skills: pins.map((pin) => {
                const skill = skills.find((item) => item.skillId === pin.skillId);
                const version = versions.find((item) => item.skillId === pin.skillId && item.version === pin.version);
                return {
                    skillId: pin.skillId,
                    version: pin.version,
                    name: skill?.displayName || pin.skillId,
                    ...(skill?.description && { description: skill.description }),
                    required: roleSkills.required(agent.role).includes(pin.skillId),
                    ...(version?.instructions && { instructions: version.instructions }),
                };
            }),
        };
        return ResponseBuilder.json(response).get();
    }

    //-- the AI providers with their keys as secret cards (opened by the agent through fleet-host's key socket)
    @Get("/agent-runtime/providers")
    @ApiResponse(RuntimeProvidersResponse)
    async providers(@Raw() req: HttpRequest) {
        const { tenant } = await this.loop.caller(req);
        const providers = await this.db.use(AiProvider).getRecords({ _eq: { tenantId: tenant.id } });
        const response: RuntimeProvidersResponse = {
            providers: providers.map((provider) => ({ type: provider.type, models: provider.models || [], ...(provider.baseUrl && { baseUrl: provider.baseUrl }), ...(provider.secret && { secret: provider.secret }) })),
        };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/status")
    @ApiResponse(RuntimeOkResponse)
    async status(@Raw() req: HttpRequest, @Body() body: RuntimeStatusBody) {
        const { agent } = await this.loop.caller(req);
        const spent = Number.isInteger(body.spendCents) && (body.spendCents ?? 0) > 0 ? Math.min(body.spendCents ?? 0, MAX_SPEND_REPORT_CENTS) : 0;
        await this.db.use(Agent).updateById(agent.id, {
            runtimeVersion: body.runtimeVersion,
            runtimeSeenAt: Date.now(),
            ...(spent && { spendCents: (agent.spendCents || 0) + spent }),
            //-- its runtime is up: equipped
            ...(agent.status === AgentStatus.EQUIPPING && { status: AgentStatus.AVAILABLE }),
        });
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }

    //-- the agent's projects with their envelopes (goal, knowledge, channels), widened to it by key sync
    @Get("/agent-runtime/projects")
    @ApiResponse(RuntimeProjectsResponse)
    async projects(@Raw() req: HttpRequest) {
        const { agent, tenant } = await this.loop.caller(req);
        const mine = (await this.db.use(Project).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "pmId", "engineerIds"] })).filter((project) => isMember(project, agent.id));
        const details = await Promise.all(mine.map((project) => this.projectService.getDetail(tenant.id, project.id, agent.id)));
        const response: RuntimeProjectsResponse = { projects: details };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/inbox/receive")
    @ApiResponse(InboxReceiveResponse)
    async receive(@Raw() req: HttpRequest, @Body() body: InboxReceiveBody) {
        const caller = await this.loop.caller(req);
        const response: InboxReceiveResponse = { items: await this.loop.receive(caller, body) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/inbox/extend")
    @ApiResponse(InboxLeaseResponse)
    async extend(@Raw() req: HttpRequest, @Body() body: InboxLeaseBody) {
        const caller = await this.loop.caller(req);
        const response: InboxLeaseResponse = await this.loop.extend(caller, body.leaseToken, body.leaseSeconds);
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/inbox/ack")
    @ApiResponse(RuntimeOkResponse)
    async ack(@Raw() req: HttpRequest, @Body() body: InboxLeaseBody) {
        const caller = await this.loop.caller(req);
        await this.loop.ack(caller, body.leaseToken);
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/relay/send")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(SendMessageResponse)
    async send(@Raw() req: HttpRequest, @Body() body: SendMessageBody) {
        const caller = await this.loop.caller(req);
        const response: SendMessageResponse = await this.loop.send(caller, body, await this.getCurrentTransaction());
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/tasks")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeTask)
    async createTask(@Raw() req: HttpRequest, @Body() body: CreateTaskBody) {
        const caller = await this.loop.caller(req);
        return ResponseBuilder.json(await this.loop.createTask(caller, body, await this.getCurrentTransaction())).get();
    }

    @Put("/agent-runtime/tasks/:id")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeTask)
    async updateTask(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateTaskBody) {
        const caller = await this.loop.caller(req);
        return ResponseBuilder.json(await this.loop.updateTask(caller, id, body, await this.getCurrentTransaction())).get();
    }

    @Get("/agent-runtime/tasks/:id")
    @ApiResponse(RuntimeTask)
    async getTask(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const caller = await this.loop.caller(req);
        return ResponseBuilder.json(await this.loop.getTask(caller, id)).get();
    }
}
