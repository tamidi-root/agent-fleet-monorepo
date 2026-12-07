import { Data, Field, IdParam } from "@clairejs/core";
import { Emits, SignalsConfig } from "../helpers/realtime-emits";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, Del, Get, type HttpRequest, Params, Post, Put, Raw, ResponseBuilder } from "@clairejs/server";

import {
    ActivityObjectType,
    ConnectionListResponse,
    ConnectorInfo,
    ConnectorListResponse,
    ConnectorRequestInfo,
    ConnectorStatus,
    CreateConnectorBody,
    CreateConnectorRequestBody,
    RealtimeEventType,
    UpdateConnectorBody,
} from "common";

import { ActivityService } from "../services/activity-service";
import { ConnectorRequestService } from "../services/connector-request-service";
import { ConnectorService } from "../services/connector-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

//-- Route params for one of a connector's requests: /connector/:id/requests/:requestId
@Data({ relaxed: true })
export class ConnectorRequestParams {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    requestId!: string;
}

//-- The company's connectors (design/connectors-plan.md §3): the owner adds, edits, pauses and removes them (adding one
//-- is the approval); everyone in the company sees them and who is connected. Details are sealed in the browser.
@Controller()
export class ConnectorController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly connectors: ConnectorService,
        private readonly requests: ConnectorRequestService,
        private readonly activityService: ActivityService,
    ) {
        super(db);
    }

    private async requireOwner(req: HttpRequest) {
        const member = await this.tenantService.requireMember(req);
        if (member.user.id !== member.tenant.ownerId) throw Errors.ACCESS_DENIED("The company owner manages connectors");
        return member;
    }

    @Get("/connector")
    @ApiResponse(ConnectorListResponse)
    async list(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: ConnectorListResponse = { connectors: await this.connectors.list(tenant.id) };
        return ResponseBuilder.json(response).get();
    }

    @Post("/connector")
    @SignalsConfig("tenant")
    @Emits([RealtimeEventType.KEY_SYNC])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ConnectorInfo)
    async create(@Raw() req: HttpRequest, @Body() body: CreateConnectorBody) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const connector = await this.connectors.create(tenant.id, body, tx);
        await this.activityService.log({ tenantId: tenant.id, verb: "added connector", object: connector.name, objectType: ActivityObjectType.CONNECTOR, objectId: connector.id, actor: user.email, actorUserId: user.id }, tx);
        return ResponseBuilder.json(await this.connectors.infoOf(tenant.id, connector.id, tx)).get();
    }

    @Put("/connector/:id")
    @SignalsConfig("tenant")
    @Emits([RealtimeEventType.KEY_SYNC])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ConnectorInfo)
    async update(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateConnectorBody) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const connector = await this.connectors.update(tenant.id, id, body, tx);
        if (body.status && body.status !== connector.status) {
            await this.activityService.log({ tenantId: tenant.id, verb: body.status === ConnectorStatus.PAUSED ? "paused connector" : "resumed connector", object: connector.name, objectType: ActivityObjectType.CONNECTOR, objectId: connector.id, actor: user.email, actorUserId: user.id }, tx);
        }
        return ResponseBuilder.json(await this.connectors.infoOf(tenant.id, id, tx)).get();
    }

    @Del("/connector/:id")
    @SignalsConfig("tenant")
    @Emits([RealtimeEventType.KEY_SYNC])
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ConnectorInfo)
    async remove(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.requireOwner(req);
        const tx = await this.getCurrentTransaction();
        const connector = await this.connectors.remove(tenant.id, id, tx);
        await this.activityService.log({ tenantId: tenant.id, verb: "removed connector", object: connector.name, objectType: ActivityObjectType.CONNECTOR, objectId: connector.id, actor: user.email, actorUserId: user.id }, tx);
        return ResponseBuilder.json(this.connectors.info({ ...connector, status: ConnectorStatus.REMOVED }, [], 0, 0)).get();
    }

    @Get("/connector/:id/connections")
    @ApiResponse(ConnectionListResponse)
    async connections(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const response: ConnectionListResponse = { connections: await this.connectors.connections(tenant.id, id) };
        return ResponseBuilder.json(response).get();
    }

    //-- the tenant owner asks the secretary to register a sign-in client, exchange a sign-in code or list a picker's
    //-- items (docs/connector-sign-in-plan.md §2, §4); the secretary hears of it on its wake socket
    @Post("/connector/:id/requests")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(ConnectorRequestInfo)
    async request(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: CreateConnectorRequestBody) {
        const { tenant } = await this.requireOwner(req);
        return ResponseBuilder.json(await this.requests.create(tenant.id, id, body, await this.getCurrentTransaction())).get();
    }

    //-- polled by the console until the secretary answers (or the request expires)
    @Get("/connector/:id/requests/:requestId")
    @ApiResponse(ConnectorRequestInfo)
    async getRequest(@Raw() req: HttpRequest, @Params() { id, requestId }: ConnectorRequestParams) {
        const { tenant } = await this.requireOwner(req);
        return ResponseBuilder.json(await this.requests.get(tenant.id, id, requestId)).get();
    }
}
