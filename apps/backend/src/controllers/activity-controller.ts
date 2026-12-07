import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import {
    AbstractHttpController,
    ApiResponse,
    Body,
    Controller,
    Get,
    type HttpRequest,
    Params,
    Post,
    Queries,
    Raw,
    ResponseBuilder,
} from "@clairejs/server";

import {
    ActivityFeed,
    ActivityFeedQuery,
    AttentionAction,
    AttentionActionBody,
    AttentionItem,
    AttentionKind,
    AttentionList,
    AttentionState,
    Attention,
    SuccessResponse,
    TenantMember,
} from "common";

import { ActivityFeedService } from "../services/activity-feed-service";
import { ActivityService } from "../services/activity-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

//-- What each action needs and does: the kinds it applies to, the new state (unset = stays open), the feed verb.
const ACTIONS: Record<AttentionAction, { kinds: AttentionKind[]; state?: AttentionState; verb: string; needsReply?: boolean }> = {
    [AttentionAction.APPROVE]: { kinds: [AttentionKind.APPROVAL], state: AttentionState.APPROVED, verb: "approved" },
    [AttentionAction.REJECT]: { kinds: [AttentionKind.APPROVAL], state: AttentionState.REJECTED, verb: "rejected" },
    [AttentionAction.ANSWER]: { kinds: [AttentionKind.QUESTION], state: AttentionState.ANSWERED, verb: "answered", needsReply: true },
    [AttentionAction.COMMENT]: { kinds: [AttentionKind.APPROVAL], verb: "asked about", needsReply: true },
    [AttentionAction.DISMISS]: { kinds: [AttentionKind.BUDGET, AttentionKind.HELP], state: AttentionState.DISMISSED, verb: "dismissed" },
};

@Controller()
export class ActivityController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly activityService: ActivityService,
        private readonly feedService: ActivityFeedService,
    ) {
        super(db);
    }

    @Get("/activity/attention")
    @ApiResponse(AttentionList)
    async listAttention(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: AttentionList = { items: await this.feedService.listAttention(tenant.id) };
        return ResponseBuilder.json(response).get();
    }

    //-- the member opened Need attention: what is open now counts as read in the side menu
    @Post("/activity/attention-seen")
    @ApiResponse(SuccessResponse)
    async markAttentionSeen(@Raw() req: HttpRequest) {
        const { member } = await this.tenantService.requireMember(req);
        await this.db.use(TenantMember).updateById(member.id, { attentionSeenAt: Date.now() });
        const response: SuccessResponse = { success: true };
        return ResponseBuilder.json(response).get();
    }

    @Post("/activity/attention/:id")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AttentionItem)
    async actOnAttention(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: AttentionActionBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const item = await this.db.use(Attention).getById(id);

        if (!item || item.tenantId !== tenant.id) {
            throw Errors.NOT_FOUND();
        }

        if (item.state !== AttentionState.OPEN) {
            throw Errors.BAD_USER_INPUT("This item is already closed");
        }

        const action = ACTIONS[body.action];
        const reply = body.reply?.trim();

        if (!action.kinds.includes(item.kind)) {
            throw Errors.BAD_USER_INPUT(`${body.action} does not apply to ${item.kind}`);
        }

        if (action.needsReply && !reply) {
            throw Errors.BAD_USER_INPUT("A reply is required");
        }

        const tx = await this.getCurrentTransaction();
        const update: Partial<Attention> = { ...(action.state && { state: action.state }), ...(reply && { reply }) };
        await this.db.use(Attention, tx).updateById(item.id, update);
        await this.activityService.log(
            { tenantId: tenant.id, actor: user.email, actorUserId: user.id, verb: action.verb, object: item.title.slice(0, 256), projectId: item.projectId },
            tx,
        );

        const [response] = await this.feedService.describe(tenant.id, [{ ...item, ...update }]);
        return ResponseBuilder.json(response).get();
    }

    @Get("/activity/feed")
    @ApiResponse(ActivityFeed)
    async getFeed(@Raw() req: HttpRequest, @Queries() query: ActivityFeedQuery) {
        const { tenant } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.feedService.getFeed(tenant.id, query)).get();
    }
}
