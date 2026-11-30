import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, type HttpRequest, Post, PublicAccess, Raw, ResponseBuilder } from "@clairejs/server";

import {
    HeartbeatBody,
    HeartbeatResponse,
    HostAgentKeyBody,
    HostAgentKey,
    HostOkResponse,
    HostSessionBody,
    HostSessionResponse,
    RegisterComputerBody,
    RegisterComputerResponse,
    RegisterPreviewBody,
    RegisterPreviewResponse,
    SignedHostBody,
} from "common";

import { RateLimiter } from "../helpers/rate-limit";
import { AgentKeyService } from "../services/agent-key-service";
import { ComputerService } from "../services/computer-service";
import { SessionService } from "../services/session-service";
import { Errors } from "../utils/errors";

//-- unauthenticated calls (token or key signature) per client IP and minute
const registerLimit = new RateLimiter(20, 60_000);
const signedLimit = new RateLimiter(60, 60_000);

const ipOf = (req: HttpRequest) => req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.clientIP || "unknown";

//-- Machine-facing API for fleet-host (docs/computer-registration.md §7–§9). No user sessions: the registration
//-- token is used once, then the computer signs with its Ed25519 key and gets a short computer session.
@Controller()
export class HostController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly computerService: ComputerService,
        private readonly sessionService: SessionService,
        private readonly agentKeyService: AgentKeyService,
    ) {
        super(db);
    }

    private limit(req: HttpRequest, limiter: RateLimiter) {
        if (!limiter.take(ipOf(req))) {
            throw Errors.TOO_MANY_REQUESTS("Too many requests, try again in a minute");
        }
    }

    //-- the name chosen in the console, without using the token
    //-- no session: the registration token or the key signature in the body is the credential
    @PublicAccess()
    @Post("/host/register/preview")
    @ApiResponse(RegisterPreviewResponse)
    async preview(@Raw() req: HttpRequest, @Body() body: RegisterPreviewBody) {
        this.limit(req, registerLimit);
        return ResponseBuilder.json(await this.computerService.preview(body.token)).get();
    }

    @PublicAccess()
    @Post("/host/register")
    @ApiResponse(RegisterComputerResponse)
    async register(@Raw() req: HttpRequest, @Body() body: RegisterComputerBody) {
        this.limit(req, registerLimit);
        return ResponseBuilder.json(await this.computerService.register(body)).get();
    }

    //-- sign-in with the computer key: a short computer session, or `removed`
    @PublicAccess()
    @Post("/host/session")
    @ApiResponse(HostSessionResponse)
    async session(@Raw() req: HttpRequest, @Body() body: HostSessionBody) {
        this.limit(req, signedLimit);
        return ResponseBuilder.json(await this.computerService.signIn(body)).get();
    }

    @Post("/host/heartbeat")
    @ApiResponse(HeartbeatResponse)
    async heartbeat(@Raw() req: HttpRequest, @Body() body: HeartbeatBody) {
        const host = this.sessionService.getHostFromRequest(req);
        const response: HeartbeatResponse = await this.computerService.heartbeat(host, body);
        return ResponseBuilder.json(response).get();
    }

    //-- the key pair fleet-host made for the agent it runs (Give computer); the owner's browser endorses it
    @Post("/host/agent-key")
    @ApiResponse(HostAgentKey)
    async agentKey(@Raw() req: HttpRequest, @Body() body: HostAgentKeyBody) {
        const host = this.sessionService.getHostFromRequest(req);
        const response: HostAgentKey = await this.agentKeyService.submit(host, body);
        return ResponseBuilder.json(response).get();
    }

    //-- signed with the key: a REMOVED computer has no session
    @PublicAccess()
    @Post("/host/removed-ack")
    @ApiResponse(HostOkResponse)
    async removedAck(@Raw() req: HttpRequest, @Body() body: SignedHostBody) {
        this.limit(req, signedLimit);
        await this.computerService.acknowledgeRemoval(body);
        const response: HostOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }

    //-- `fleet-host unregister`: refused while an agent uses the computer
    @Post("/host/unregister")
    @ApiResponse(HostOkResponse)
    async unregister(@Raw() req: HttpRequest) {
        const host = this.sessionService.getHostFromRequest(req);
        await this.computerService.unregister(host);
        const response: HostOkResponse = { ok: true };
        return ResponseBuilder.json(response).get();
    }
}
