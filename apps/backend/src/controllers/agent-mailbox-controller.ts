import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import {
    AbstractHttpController,
    ApiResponse,
    Body,
    Controller,
    Del,
    Get,
    type HttpRequest,
    Params,
    Post,
    Queries,
    Raw,
    ResponseBuilder,
} from "@clairejs/server";

import {
    ActivityObjectType,
    AddAgentMailboxBody,
    AgentMailboxListResponse,
    AgentMailboxParam,
    MailDiscoverQuery,
    MailDiscoverResponse,
    RealtimeEventType,
} from "common";

import { Emits, SignalsConfig } from "../helpers/realtime-emits";
import { ActivityService } from "../services/activity-service";
import { AgentMailboxService } from "../services/agent-mailbox-service";
import { AgentService } from "../services/agent-service";
import { MailDiscoverService } from "../services/mail-discover-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

//-- The inboxes an agent may read, on its Communication tab (docs/agent-mail-plan.md §3): the tenant owner gives it the
//-- company's IMAP connectors and takes them back; everyone in the company sees which. And the IMAP server guessed for a
//-- mail domain, when the tenant owner adds one (§2).
@Controller()
export class AgentMailboxController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly agentService: AgentService,
        private readonly mailboxes: AgentMailboxService,
        private readonly discovery: MailDiscoverService,
        private readonly activityService: ActivityService,
    ) {
        super(db);
    }

    private async requireOwner(req: HttpRequest) {
        const member = await this.tenantService.requireMember(req);
        if (member.user.id !== member.tenant.ownerId)
            throw Errors.ACCESS_DENIED("The company owner gives an agent inboxes to read");
        return member;
    }

    @Get("/agent/:id/mailboxes")
    @ApiResponse(AgentMailboxListResponse)
    async list(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const agent = await this.agentService.requireAgent(tenant.id, id);
        const response: AgentMailboxListResponse = { mailboxes: await this.mailboxes.list(agent.id) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/agent/:id/mailboxes")
    @SignalsConfig("agent")
    @Emits([RealtimeEventType.KEY_SYNC, RealtimeEventType.AGENT_MAILBOXES], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentMailboxListResponse)
    async add(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: AddAgentMailboxBody) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        const connector = await this.mailboxes.add(agent, body.connectorId, tx);
        await this.activityService.log(
            {
                tenantId: tenant.id,
                verb: `gave the inbox ${connector.name} to`,
                object: agent.name,
                objectType: ActivityObjectType.AGENT,
                objectId: agent.id,
                actor: user.email,
                actorUserId: user.id,
            },
            tx,
        );
        const response: AgentMailboxListResponse = { mailboxes: await this.mailboxes.list(agent.id, tx) };
        return ResponseBuilder.json(response).get();
    }

    @Del("/agent/:id/mailboxes/:mailboxId")
    @SignalsConfig("agent")
    @Emits([RealtimeEventType.AGENT_MAILBOXES], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentMailboxListResponse)
    async remove(@Raw() req: HttpRequest, @Params() { id, mailboxId }: AgentMailboxParam) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        const removed = (await this.mailboxes.list(agent.id, tx)).find((item) => item.id === mailboxId);
        await this.mailboxes.remove(agent.id, mailboxId, tx);
        if (removed) {
            await this.activityService.log(
                {
                    tenantId: tenant.id,
                    verb: `took the inbox ${removed.name} from`,
                    object: agent.name,
                    objectType: ActivityObjectType.AGENT,
                    objectId: agent.id,
                    actor: user.email,
                    actorUserId: user.id,
                },
                tx,
            );
        }
        const response: AgentMailboxListResponse = { mailboxes: await this.mailboxes.list(agent.id, tx) };
        return ResponseBuilder.json(response).get();
    }

    //-- the IMAP server for a mail domain: the domain only, nothing kept
    @Get("/mail/discover")
    @ApiResponse(MailDiscoverResponse)
    async discover(@Raw() req: HttpRequest, @Queries() query: MailDiscoverQuery) {
        await this.requireOwner(req);
        return ResponseBuilder.json(await this.discovery.discover(query.domain)).get();
    }
}
