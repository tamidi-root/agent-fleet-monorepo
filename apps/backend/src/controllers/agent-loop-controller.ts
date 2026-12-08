import { createHash, randomBytes } from "node:crypto";

import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiDescription, ApiResponse, Body, Controller, Get, type HttpRequest, Params, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";

import { TagTaskBody,
    Agent,
    AgentChannelListResponse,
    RealtimeEventType,
    ChatTypingBody,
    ReportAgentChannelBody,
    AgentKeyStatus,
    AgentStatus,
    AiProvider,
    AiProviderType,
    PlatformModelKind,
    CreateTaskBody,
    InboxLeaseBody,
    InboxLeaseResponse,
    InboxReceiveBody,
    InboxReceiveResponse,
    KnowledgeClaim,
    KnowledgeCommitBody,
    KnowledgeCommitted,
    KnowledgeFailBody,
    KnowledgeFileBody,
    KnowledgeFileUpload,
    KnowledgeItem,
    KnowledgeTextUrl,
    KnowledgeVersionBody,
    Project,
    ProjectConnector,
    ReportConnectionBody,
    RuntimeConnectorsResponse,
    RuntimeProjectsResponse,
    RuntimeProvidersResponse,
    RuntimeKnowledgeResponse,
    RuntimeKnowledgeSaved,
    SaveKnowledgeBody,
    SetProjectEnvironmentsBody,
    RuntimeEnvironmentsResponse,
    RuntimeMe,
    RuntimeSkillsResponse,
    Skill,
    SkillVersion,
    RuntimeConfig,
    RuntimeOkResponse,
    RuntimeAttentionResponse,
    RuntimeAttentionStatus,
    RuntimeInstallBody,
    RuntimeChatFileBody,
    RuntimeChatRepliesBody,
    RuntimeChatRepliesResponse,
    RuntimeRelaySinceBody,
    ChatFileUpload,
    ChatFileUrl,
    ChatFileUrlBody,
    CHAT_FILE_MAX_BYTES,
    RuntimeStatusBody,
    RuntimeTask,
    SendMessageBody,
    SendMessageResponse,
    BrowserSessionInfo,
    ConnectorKind,
    TaskDetailResponse,
    TaskFileUrl,
    TaskFileUrlBody,
    TaskListResponse,
    TenantKey,
    RuntimeTeamResponse,
    UpdateTaskBody,
    User,
} from "common";

import { McpTool } from "../mcp/mcp-tool-decorator";
import { AgentChannelService } from "../services/agent-channel-service";
import { AgentGitKeyService } from "../services/agent-git-key-service";
import { AgentKeyService } from "../services/agent-key-service";
import { AgentLoopService } from "../services/agent-loop-service";
import { AgentSpaceService } from "../services/agent-space-service";
import { BrowserSessionService } from "../services/browser-session-service";
import { ConnectorRequestService } from "../services/connector-request-service";
import { ConnectorService } from "../services/connector-service";
import { AgentService, parseSkillRef } from "../services/agent-service";
import { KnowledgeService } from "../services/knowledge-service";
import { isMember, ProjectService, readsProject } from "../services/project-service";
import { Errors } from "../utils/errors";
import { UploadService } from "../services/upload-service";
import { RealtimeEventService } from "../services/realtime/realtime-event-service";
import { byPriority } from "../services/company-settings-service";
import { AiUsageService } from "../services/ai-usage-service";
import { PlatformCatalogService } from "../services/platform-catalog-service";
import { PlatformTokenService } from "../services/platform-token-service";
import { SignalsConfig } from "../helpers/realtime-emits";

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
        private readonly agentKeys: AgentKeyService,
        private readonly connectors: ConnectorService,
        private readonly knowledge: KnowledgeService,
        private readonly space: AgentSpaceService,
        private readonly browserSessions: BrowserSessionService,
        private readonly uploadService: UploadService,
        private readonly channels: AgentChannelService,
        private readonly realtime: RealtimeEventService,
        private readonly platformTokens: PlatformTokenService,
        private readonly catalog: PlatformCatalogService,
        private readonly usage: AiUsageService,
        private readonly gitKeys: AgentGitKeyService,
        private readonly connectorRequests: ConnectorRequestService,
    ) {
        super(db);
    }

    //-- one versioned document; the runtime compares `version` and applies changes between tasks
    @Get("/agent-runtime/config")
    @ApiResponse(RuntimeConfig)
    async config(@Raw() req: HttpRequest) {
        const { agent, tenant } = await this.loop.caller(req);
        const [roleSkills, providers, key, projects, knowledge, projectConnectors, offered] = await Promise.all([
            this.agentService.getRoleSkills(),
            this.db.use(AiProvider).getRecords({ _eq: { tenantId: tenant.id } }),
            this.db.use(TenantKey).getOne({ _eq: { tenantId: tenant.id } }, { projection: ["fingerprint"] }),
            this.db.use(Project).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "name", "pmId", "engineerIds", "tags", "lastModified"] }),
            this.db.use(KnowledgeItem).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["projectId", "lastModified"] }),
            this.db.use(ProjectConnector).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["projectId", "lastModified"] }),
            this.connectors.offeredTo(tenant.id, agent),
        ]);
        const latest = (projectId: string, base: number) =>
            [...knowledge, ...projectConnectors].filter((record) => record.projectId === projectId).reduce((max, record) => Math.max(max, record.lastModified || 0), base);

        const body: Omit<RuntimeConfig, "version"> = {
            agentId: agent.id,
            name: agent.name,
            role: agent.role,
            ...(agent.personality && { personality: agent.personality }),
            ...(agent.avatar && { avatarUrl: await this.uploadService.publicUrl(agent.avatar) }),
            tenantId: tenant.id,
            ...(key && { tenantKeyFingerprint: key.fingerprint }),
            ...(agent.budgetCents !== undefined && { budgetCents: agent.budgetCents }),
            spendCents: agent.spendCents || 0,
            skills: (agent.skills || []).map((ref) => {
                const { skillId, version } = parseSkillRef(ref);
                return { skillId, version, required: roleSkills.required(agent.role).includes(skillId) };
            }),
            providers: byPriority(providers).map((provider, priority) =>
                provider.type === AiProviderType.PLATFORM
                    ? { type: provider.type, models: provider.models || [], baseUrl: this.platformTokens.baseUrl, hasKey: true, priority, manaBought: tenant.manaBought || 0 }
                    : { type: provider.type, models: provider.models || [], ...(provider.baseUrl && { baseUrl: provider.baseUrl }), hasKey: !!provider.secret, priority },
            ),
            projects: projects
                .filter((project) => readsProject(project, agent))
                .map((project) => ({ id: project.id, name: project.name, version: latest(project.id, project.lastModified || 0), tags: project.tags || [] })),
            connectorsVersion: createHash("sha256").update(JSON.stringify(offered)).digest("base64url").slice(0, 16),
            knowledgeVersion: await this.knowledge.versionFor(tenant.id, agent),
            channelsVersion: await this.channels.versionFor(agent.id),
            ...(agent.jobsVersion && { jobsVersion: agent.jobsVersion }),
        };
        const gitKeyVersion = await this.gitKeys.versionFor(agent.id);
        if (gitKeyVersion) body.gitKeyVersion = gitKeyVersion;
        const connectorRequestsVersion = await this.connectorRequests.versionFor(tenant.id, agent);
        if (connectorRequestsVersion) body.connectorRequestsVersion = connectorRequestsVersion;
        //-- the version follows the avatar itself, not its URL (which may be signed afresh on every call)
        const versioned = { ...body, avatarUrl: agent.avatar };
        const response: RuntimeConfig = { version: createHash("sha256").update(JSON.stringify(versioned)).digest("base64url").slice(0, 22), ...body };
        return ResponseBuilder.json(response).get();
    }

    //-- the agent's own profile on the platform (its my_profile tool): who it is here, and its avatar to use elsewhere
    @Get("/agent-runtime/me")
    @ApiResponse(RuntimeMe)
    async me(@Raw() req: HttpRequest) {
        const { agent } = await this.loop.caller(req);
        const avatarUrl = await this.uploadService.publicUrl(agent.avatar);
        const response: RuntimeMe = {
            id: agent.id,
            name: agent.name,
            role: agent.role,
            ...(agent.personality && { personality: agent.personality }),
            ...(avatarUrl && { avatarUrl }),
        };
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
                    //-- a company skill: sealed, opened by the agent through its key socket
                    ...(version?.content && skill?.tenantId === agent.tenantId && { content: version.content }),
                };
            }),
        };
        return ResponseBuilder.json(response).get();
    }

    //-- the AI providers with their keys as secret cards (opened by the agent through fleet-host's key socket)
    @Get("/agent-runtime/providers")
    @ApiResponse(RuntimeProvidersResponse)
    async providers(@Raw() req: HttpRequest) {
        const { agent, tenant } = await this.loop.caller(req);
        const providers = byPriority(await this.db.use(AiProvider).getRecords({ _eq: { tenantId: tenant.id } }));
        //-- Platform tokens: the agent's own key on the platform LiteLLM, made on first use. LiteLLM unreachable: the
        //-- provider comes without a key and the agent uses the next one until it fetches again.
        const platform = providers.some((provider) => provider.type === AiProviderType.PLATFORM);
        const platformKey = platform ? await this.platformTokens.keyFor(agent).catch(() => undefined) : undefined;
        const embeddingModels = platform ? await this.catalog.models(PlatformModelKind.EMBEDDING) : [];
        const response: RuntimeProvidersResponse = {
            providers: providers.map((provider, priority) =>
                provider.type === AiProviderType.PLATFORM
                    ? { type: provider.type, models: provider.models || [], embeddingModels, baseUrl: this.platformTokens.baseUrl, ...(platformKey && { key: platformKey }), priority }
                    : { type: provider.type, models: provider.models || [], ...(provider.baseUrl && { baseUrl: provider.baseUrl }), ...(provider.secret && { secret: provider.secret }), priority },
            ),
        };
        return ResponseBuilder.json(response).get();
    }

    //-- the agent started or stopped writing its reply in the console chat: open consoles show it typing
    @Post("/agent-runtime/chat/typing")
    @ApiResponse(RuntimeOkResponse)
    async typing(@Raw() req: HttpRequest, @Body() body: ChatTypingBody) {
        const { agent, tenant } = await this.loop.caller(req);
        await this.realtime.publish(tenant.id, RealtimeEventType.CHAT_TYPING, { agentId: agent.id, typing: body.typing === true });
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/status")
    @ApiResponse(RuntimeOkResponse)
    async status(@Raw() req: HttpRequest, @Body() body: RuntimeStatusBody) {
        const { agent, tenant } = await this.loop.caller(req);
        //-- first: if this fails the agent keeps both and sends them again
        if (body.ownKeySpend) {
            await this.usage.addOwnKey(tenant.id, agent.id, body.ownKeySpend);
        }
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
        const mine = (await this.db.use(Project).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "pmId", "engineerIds"] })).filter((project) => readsProject(project, agent));
        const details = await Promise.all(mine.map((project) => this.projectService.getDetail(tenant.id, project.id, agent.id)));
        const response: RuntimeProjectsResponse = { projects: details };
        return ResponseBuilder.json(response).get();
    }

    //-- knowledge the agent reads (the company's, and its projects'; the secretary every project's) and where it writes
    @Get("/agent-runtime/knowledge")
    @ApiResponse(RuntimeKnowledgeResponse)
    async knowledgeItems(@Raw() req: HttpRequest) {
        const { agent, tenant } = await this.loop.caller(req);
        return ResponseBuilder.json(await this.knowledge.forAgent(tenant.id, agent)).get();
    }

    @Post("/agent-runtime/knowledge")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeKnowledgeSaved)
    async addKnowledge(@Raw() req: HttpRequest, @Body() body: SaveKnowledgeBody) {
        const { agent, tenant } = await this.loop.caller(req);
        const saved = await this.knowledge.saveAsAgent(tenant.id, agent, body, undefined, await this.getCurrentTransaction());
        const response: RuntimeKnowledgeSaved = { id: saved.id };
        return ResponseBuilder.json(response).get();
    }

    @Put("/agent-runtime/knowledge/:id")
    @SignalsConfig("tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeKnowledgeSaved)
    async updateKnowledge(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: SaveKnowledgeBody) {
        const { agent, tenant } = await this.loop.caller(req);
        const saved = await this.knowledge.saveAsAgent(tenant.id, agent, body, id, await this.getCurrentTransaction());
        const response: RuntimeKnowledgeSaved = { id: saved.id };
        return ResponseBuilder.json(response).get();
    }

    //-- a link to upload a knowledge file encrypted on the agent's computer (knowledge_write with a file)
    @Post("/agent-runtime/knowledge/files")
    @ApiResponse(KnowledgeFileUpload)
    async knowledgeFile(@Raw() req: HttpRequest, @Body() body: KnowledgeFileBody) {
        const response: KnowledgeFileUpload = await this.knowledge.fileUploadAsAgent(await this.loop.caller(req), body);
        return ResponseBuilder.json(response).get();
    }

    //-- processing an item into its shared layer (docs/shared-memory-plan.md): claim, renew, commit the batch, or fail
    @Post("/agent-runtime/knowledge/:id/claim")
    @ApiResponse(KnowledgeClaim)
    async claimKnowledge(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: KnowledgeVersionBody) {
        const response: KnowledgeClaim = await this.knowledge.claim(await this.loop.caller(req), id, body.version);
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/knowledge/:id/renew")
    @ApiResponse(KnowledgeVersionBody)
    async renewKnowledge(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: KnowledgeVersionBody) {
        const { version } = await this.knowledge.renew(await this.loop.caller(req), id, body.version);
        const response: KnowledgeVersionBody = { version };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/knowledge/:id/commit")
    @ApiResponse(KnowledgeCommitted)
    async commitKnowledge(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: KnowledgeCommitBody) {
        const response: KnowledgeCommitted = await this.knowledge.commit(await this.loop.caller(req), id, body.version, body.data);
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/knowledge/:id/fail")
    @ApiResponse(KnowledgeVersionBody)
    async failKnowledge(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: KnowledgeFailBody) {
        await this.knowledge.fail(await this.loop.caller(req), id, body.version, body.failure, body.limit);
        const response: KnowledgeVersionBody = { version: body.version };
        return ResponseBuilder.json(response).get();
    }

    //-- the kept text of the version processed last, for knowledge_read
    @Post("/agent-runtime/knowledge/:id/text-url")
    @ApiResponse(KnowledgeTextUrl)
    async knowledgeText(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const response: KnowledgeTextUrl = await this.knowledge.textUrl(await this.loop.caller(req), id);
        return ResponseBuilder.json(response).get();
    }

    //-- the project's PM sets where it is deployed (docs/agent-git-access-plan.md §3.2): the whole list, URLs sealed by
    //-- its runtime; it can't let itself test production (the tenant owner's call)
    @Put("/agent-runtime/projects/:id/environments")
    @SignalsConfig("caller")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeEnvironmentsResponse)
    async setEnvironments(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: SetProjectEnvironmentsBody) {
        const { agent, tenant } = await this.loop.caller(req);
        const tx = await this.getCurrentTransaction();
        const project = await this.projectService.requireProject(tenant.id, id, tx);
        if (project.pmId !== agent.id) throw Errors.ACCESS_DENIED("Only the project's PM (or the tenant owner) sets its environments");
        const environments = await this.projectService.setEnvironments(project, body.environments, false, tx);
        //-- the tenant owner's browser widens the URLs to the project's other readers
        await this.realtime.publish(tenant.id, RealtimeEventType.KEY_SYNC, { tx });
        const response: RuntimeEnvironmentsResponse = { environments };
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

    //-- the agent hands its browser over to a person (a captcha): a session to put in its chat message, then its state
    @Post("/agent-runtime/browser-sessions")
    @ApiResponse(BrowserSessionInfo)
    async openBrowserSession(@Raw() req: HttpRequest) {
        const response: BrowserSessionInfo = await this.browserSessions.open(await this.loop.caller(req));
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent-runtime/browser-sessions/:id")
    @ApiResponse(BrowserSessionInfo)
    async browserSession(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const response: BrowserSessionInfo = await this.browserSessions.ofAgent(await this.loop.caller(req), id);
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/browser-sessions/:id/end")
    @ApiResponse(BrowserSessionInfo)
    async endBrowserSession(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const response: BrowserSessionInfo = await this.browserSessions.endByAgent(await this.loop.caller(req), id);
        return ResponseBuilder.json(response).get();
    }

    //-- asking the owner for help (design: owner help): a screenshot for the chat, an item in Need attention, the answer
    @Post("/agent-runtime/chat/files")
    @ApiResponse(ChatFileUpload)
    async uploadChatFile(@Raw() req: HttpRequest, @Body() body: RuntimeChatFileBody) {
        const { agent, tenant } = await this.loop.caller(req);
        if (body.size > CHAT_FILE_MAX_BYTES + 1024) throw Errors.BAD_USER_INPUT("Files are up to 20 MB");
        const objectKey = `chat/${randomBytes(18).toString("base64url")}`;
        const { url, expiresAt } = await this.space.link(tenant, agent, objectKey, "write");
        const response: ChatFileUpload = { objectKey, url, expiresAt };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/attention")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeAttentionResponse)
    async raiseHelp(@Raw() req: HttpRequest) {
        const item = await this.loop.raiseHelp(await this.loop.caller(req), await this.getCurrentTransaction());
        const response: RuntimeAttentionResponse = { id: item.id };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/installs")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeAttentionResponse)
    async raiseInstall(@Raw() req: HttpRequest, @Body() body: RuntimeInstallBody) {
        const item = await this.loop.raiseInstall(await this.loop.caller(req), body.packages, await this.getCurrentTransaction());
        const response: RuntimeAttentionResponse = { id: item.id };
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent-runtime/attention/:id")
    @ApiResponse(RuntimeAttentionStatus)
    async attentionStatus(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const item = await this.loop.ownAttention(await this.loop.caller(req), id);
        const response: RuntimeAttentionStatus = { id: item.id, state: item.state, ...(item.reply && { reply: item.reply }) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/attention/:id/close")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeOkResponse)
    async closeHelp(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        await this.loop.closeHelp(await this.loop.caller(req), id, await this.getCurrentTransaction());
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/chat/replies")
    @ApiResponse(RuntimeChatRepliesResponse)
    async ownerReplies(@Raw() req: HttpRequest, @Body() body: RuntimeChatRepliesBody) {
        const response: RuntimeChatRepliesResponse = { messages: await this.loop.ownerReplies(await this.loop.caller(req), body.after) };
        return ResponseBuilder.json(response).get();
    }

    //-- an internal thread's messages to this agent since a time (follow-ups whose queue pointers wait behind the one in
    //-- flight); only reads: the pointers are still delivered and acked as usual
    //-- a file that came with a message from another agent (docs/internal-channel-plan.md §3)
    @Post("/agent-runtime/relay/messages/:id/file-url")
    @ApiResponse(ChatFileUrl)
    async relayFileUrl(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ChatFileUrlBody) {
        const response: ChatFileUrl = await this.loop.relayFileUrl(await this.loop.caller(req), id, body.objectKey);
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent-runtime/relay/since")
    @ApiResponse(RuntimeChatRepliesResponse)
    async relaySince(@Raw() req: HttpRequest, @Body() body: RuntimeRelaySinceBody) {
        const response: RuntimeChatRepliesResponse = { messages: await this.loop.relaySince(await this.loop.caller(req), body.threadKey, body.after) };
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

    //-- the project's PM (or the secretary) tags a task with the project's features
    @Put("/agent-runtime/tasks/:id/tags")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(RuntimeTask)
    async tagTask(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: TagTaskBody) {
        const caller = await this.loop.caller(req);
        return ResponseBuilder.json(await this.loop.tagTask(caller, id, body, await this.getCurrentTransaction())).get();
    }

    //-- the open tasks this agent holds or gave (triage looks for the one a message is about; the review queue)
    @Get("/agent-runtime/tasks/open")
    @McpTool({ name: "list_my_tasks", openOutput: true })
    @ApiDescription("Your open tasks: the ones you hold and the ones you gave, newest first, with their status and who holds them.")
    @ApiResponse(TaskListResponse)
    async openTasks(@Raw() req: HttpRequest) {
        const caller = await this.loop.caller(req);
        const projectId = await this.loop.workProject(req, caller);
        const response: TaskListResponse = { tasks: await this.loop.tasksOf(caller.tenant.id, caller.agent.id, true, projectId) };
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent-runtime/tasks/:id")
    @ApiResponse(RuntimeTask)
    async getTask(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const caller = await this.loop.caller(req);
        return ResponseBuilder.json(await this.loop.getTask(caller, id)).get();
    }

    //-- a task with its hand-ins, reviews and the tasks broken down from it, for the agents in its chain (the giver and
    //-- receiver of it or of a task above it)
    @Get("/agent-runtime/tasks/:id/detail")
    @McpTool({ name: "get_task", openOutput: true })
    @ApiDescription("One task you hold, gave, or that is part of one of yours, by id (from list_my_tasks): its events (hand-ins, reviews, notes) and the tasks broken down from it.")
    @ApiResponse(TaskDetailResponse)
    async taskDetail(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const caller = await this.loop.caller(req);
        const { agent, tenant } = caller;
        if (!(await this.loop.inTaskChain(tenant.id, id, agent.id))) throw Errors.NOT_FOUND("Task not found");
        const response: TaskDetailResponse = await this.loop.detail(tenant.id, id);
        //-- called for a project's work: only that project's tasks
        const projectId = await this.loop.workProject(req, caller);
        if (projectId && response.task.projectId !== projectId) throw Errors.NOT_FOUND("Task not found in the project you work on");
        return ResponseBuilder.json(response).get();
    }

    //-- the connectors this agent may use, with its projects' settings (design/connectors-plan.md §4.3)
    @Get("/agent-runtime/connectors")
    @ApiResponse(RuntimeConnectorsResponse)
    async runtimeConnectors(@Raw() req: HttpRequest) {
        const { agent, tenant } = await this.loop.caller(req);
        const response: RuntimeConnectorsResponse = { connectors: await this.connectors.offeredTo(tenant.id, agent) };
        return ResponseBuilder.json(response).get();
    }

    //-- the agent's own Slack and Lark apps, sealed for it (design/chat-socket-plan.md §9.3)
    @Get("/agent-runtime/channels")
    @ApiResponse(AgentChannelListResponse)
    async runtimeChannels(@Raw() req: HttpRequest) {
        const { agent } = await this.loop.caller(req);
        const response: AgentChannelListResponse = { channels: await this.channels.list(agent.id) };
        return ResponseBuilder.json(response).get();
    }

    //-- how the agent's connection to one of its apps is (never a credential)
    @Put("/agent-runtime/channels/:id")
    @ApiResponse(RuntimeOkResponse)
    async reportChannel(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ReportAgentChannelBody) {
        const { agent, tenant } = await this.loop.caller(req);
        if (await this.channels.report(agent.id, id, body)) await this.realtime.publish(tenant.id, RealtimeEventType.AGENT_CHANNELS, { agentId: agent.id });
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }

    //-- the agent's own connection to a connector: for visibility (never a credential)
    @Put("/agent-runtime/connections/:id")
    @ApiResponse(RuntimeOkResponse)
    async reportConnection(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: ReportConnectionBody) {
        const { agent, tenant } = await this.loop.caller(req);
        await this.connectors.report(tenant.id, agent, id, body);
        const response: RuntimeOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }

    //-- a file a hand-in points to (screenshots), for agents in the task's chain
    @Post("/agent-runtime/tasks/:id/file-url")
    @ApiResponse(TaskFileUrl)
    async taskFileUrl(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: TaskFileUrlBody) {
        const { agent, tenant } = await this.loop.caller(req);
        if (!(await this.loop.inTaskChain(tenant.id, id, agent.id))) throw Errors.ACCESS_DENIED("Only the agents this task concerns read its files");
        const response: TaskFileUrl = await this.loop.taskFileUrl(tenant, id, body.objectKey);
        return ResponseBuilder.json(response).get();
    }

    //-- the company's agents, what they manage, and their endorsed keys (to give work and to seal for)
    @Get("/agent-runtime/team")
    @ApiResponse(RuntimeTeamResponse)
    async team(@Raw() req: HttpRequest) {
        const { tenant } = await this.loop.caller(req);
        const [agents, projects, keys, owner, workOf] = await Promise.all([
            this.db.use(Agent).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "name", "role", "status", "skills"] }),
            this.db.use(Project).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "pmId", "engineerIds"] }),
            this.agentKeys.list(tenant.id, [AgentKeyStatus.ACTIVE]),
            this.db.use(User).getById(tenant.ownerId, { projection: ["id", "displayName"] }).catch(() => undefined),
            this.loop.workloads(tenant.id),
        ]);
        const response: RuntimeTeamResponse = {
            ownerId: tenant.ownerId,
            ...(owner?.displayName && { ownerName: owner.displayName }),
            members: agents
                .filter((agent) => agent.status !== AgentStatus.DELETED)
                .map((agent) => ({
                    id: agent.id,
                    name: agent.name,
                    role: agent.role,
                    status: agent.status,
                    projectIds: projects.filter((project) => isMember(project, agent.id)).map((project) => project.id),
                    manages: projects.filter((project) => project.pmId === agent.id).map((project) => project.id),
                    skills: (agent.skills || []).map((ref) => parseSkillRef(ref).skillId),
                    ...workOf(agent.id),
                })),
            keys: keys.filter((key) => !!key.endorsement),
        };
        return ResponseBuilder.json(response).get();
    }
}
