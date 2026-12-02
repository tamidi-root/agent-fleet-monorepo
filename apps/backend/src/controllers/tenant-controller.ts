import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import {
    AbstractHttpController,
    ApiResponse,
    Body,
    Controller,
    Get,
    type HttpRequest,
    Post,
    Put,
    Raw,
    ResponseBuilder,
} from "@clairejs/server";

import {
    Activity,
    ActivityStatus,
    AddKeyLockerBody,
    CheckDomainBody,
    CreateTenantBody,
    DomainCheckResult,
    fromBase64Url,
    KeyLockerKind,
    Tenant,
    TenantKey,
    TenantKeyInfo,
    tenantKeyFingerprint,
    TenantKeyResponse,
    TenantMember,
    TenantMemberRole,
    TenantOverview,
    UpdateTenantBody,
    User,
    UserCompany,
} from "common";

import { DnsService } from "../services/dns-service";
import { SessionService } from "../services/session-service";
import { TenantService } from "../services/tenant-service";
import { Errors } from "../utils/errors";

@Controller()
export class TenantController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly sessionService: SessionService,
        private readonly tenantService: TenantService,
        private readonly dnsService: DnsService,
    ) {
        super(db);
    }

    @Post("/tenant/check-domain")
    @ApiResponse(DomainCheckResult)
    async checkDomain(@Raw() req: HttpRequest, @Body() body: CheckDomainBody) {
        this.sessionService.getUserFromRequest(req);
        const info = await this.dnsService.check(body.domain);
        const response: DomainCheckResult = { ...info, taken: info.valid && (await this.tenantService.isDomainTaken(info.domain)) };
        return ResponseBuilder.json(response).get();
    }

    //-- onboarding: the signed-in user creates a company and becomes its owner
    @Post("/tenant")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(UserCompany)
    async createTenant(@Raw() req: HttpRequest, @Body() body: CreateTenantBody) {
        const user = this.sessionService.getUserFromRequest(req);
        const name = body.name.trim();

        if (!name) {
            throw Errors.BAD_USER_INPUT("Company name is required");
        }

        //-- one company per person
        const tx = await this.getCurrentTransaction();
        if (await this.db.use(TenantMember, tx).getOne({ _eq: { userId: user.id, role: TenantMemberRole.OWNER } }, { projection: ["id"] })) {
            throw Errors.COMPANY_EXISTS("You already have a company");
        }

        if (body.acceptTerms !== true) {
            throw Errors.BAD_USER_INPUT("The terms must be accepted");
        }

        //-- the domain can't change later, so it must already receive mail
        const dnsInfo = await this.dnsService.check(body.emailDomain);

        if (!dnsInfo.valid || !dnsInfo.mx.length) {
            throw Errors.DOMAIN_NOT_VERIFIED(`No MX records for ${dnsInfo.domain}`);
        }

        if (await this.tenantService.isDomainTaken(dnsInfo.domain)) {
            throw Errors.DOMAIN_TAKEN();
        }

        const tenant = await this.tenantService.createTenant({ name, emailDomain: dnsInfo.domain, ownerId: user.id }, tx);

        await this.db.use(Activity, tx).createOne({
            tenantId: tenant.id,
            actor: user.email,
            verb: "created company",
            object: tenant.name,
            status: ActivityStatus.DONE,
        });

        const response: UserCompany = {
            id: tenant.id,
            name: tenant.name,
            emailDomain: tenant.emailDomain,
            role: TenantMemberRole.OWNER,
            agentCount: 0,
        };

        return ResponseBuilder.json(response).get();
    }

    @Get("/tenant/current")
    @ApiResponse(TenantOverview)
    async getCurrent(@Raw() req: HttpRequest) {
        const { tenant, user } = await this.tenantService.requireMember(req);
        return ResponseBuilder.json(await this.overview(tenant, user.id)).get();
    }

    @Put("/tenant/current")
    @ApiResponse(TenantOverview)
    async updateCurrent(@Raw() req: HttpRequest, @Body() body: UpdateTenantBody) {
        const { tenant, user } = await this.tenantService.requireMember(req);
        const name = body.name.trim();

        if (!name) {
            throw Errors.BAD_USER_INPUT("Company name is required");
        }

        await this.db.use(Tenant).updateById(tenant.id, { name });
        return ResponseBuilder.json(await this.overview({ ...tenant, name }, user.id)).get();
    }

    @Get("/tenant/key")
    @ApiResponse(TenantKeyResponse)
    async getKey(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const key = await this.db.use(TenantKey).getOne({ _eq: { tenantId: tenant.id } });
        const response: TenantKeyResponse = key ? { key: this.keyInfo(key) } : {};
        return ResponseBuilder.json(response).get();
    }

    //-- Once per company, by the owner, at the end of onboarding. The platform gets public keys and lockers it can't
    //-- open (design/encryption-plan.md §2); it checks only that they are well formed.
    @Post("/tenant/key")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(TenantKeyResponse)
    async setKey(@Raw() req: HttpRequest, @Body() body: TenantKeyInfo) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();

        if (tenant.ownerId !== user.id) {
            throw Errors.ACCESS_DENIED();
        }
        if (await this.db.use(TenantKey, tx).getOne({ _eq: { tenantId: tenant.id } }, { projection: ["id"] })) {
            throw Errors.KEY_EXISTS();
        }

        const encryptionPublicKey = fromBase64Url(body.encryptionPublicKey);
        const signingPublicKey = fromBase64Url(body.signingPublicKey);
        if (encryptionPublicKey.length !== 32 || signingPublicKey.length !== 32 || (await tenantKeyFingerprint(encryptionPublicKey, signingPublicKey)) !== body.fingerprint) {
            throw Errors.BAD_USER_INPUT("Invalid public keys");
        }
        if (!body.lockers.some((locker) => locker.kind === KeyLockerKind.RECOVERY_CODE)) {
            throw Errors.BAD_USER_INPUT("A recovery code is required");
        }
        if (body.lockers.some((locker) => locker.kind === KeyLockerKind.PASSKEY && !locker.credentialId)) {
            throw Errors.BAD_USER_INPUT("A passkey needs its credential id");
        }

        const key = await this.db.use(TenantKey, tx).createOne({
            tenantId: tenant.id,
            fingerprint: body.fingerprint,
            encryptionPublicKey: body.encryptionPublicKey,
            signingPublicKey: body.signingPublicKey,
            lockers: body.lockers,
            createdBy: user.id,
        });
        await this.db.use(Activity, tx).createOne({ tenantId: tenant.id, actor: user.email, actorUserId: user.id, verb: "set up the encryption key", status: ActivityStatus.DONE });

        const response: TenantKeyResponse = { key: this.keyInfo(key) };
        return ResponseBuilder.json(response).get();
    }

    //-- Another passkey for the same key (Settings → Encryption key): the browser opened a locker with the recovery code
    //-- or a passkey and locked the key again for the new passkey. The recovery code's locker never changes.
    @Post("/tenant/key/lockers")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(TenantKeyResponse)
    async addKeyLocker(@Raw() req: HttpRequest, @Body() body: AddKeyLockerBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();

        if (tenant.ownerId !== user.id) {
            throw Errors.ACCESS_DENIED();
        }
        const key = await this.db.use(TenantKey, tx).getOne({ _eq: { tenantId: tenant.id } });
        if (!key) {
            throw Errors.NOT_FOUND("The company has no key yet");
        }
        const { locker } = body;
        if (locker.kind !== KeyLockerKind.PASSKEY || !locker.credentialId) {
            throw Errors.BAD_USER_INPUT("Only passkeys can be added");
        }
        if (key.lockers.length >= 16) {
            throw Errors.BAD_USER_INPUT("Remove a passkey first");
        }

        const lockers = [...key.lockers.filter((item) => item.credentialId !== locker.credentialId), locker];
        await this.db.use(TenantKey, tx).updateById(key.id, { lockers });
        await this.db.use(Activity, tx).createOne({ tenantId: tenant.id, actor: user.email, actorUserId: user.id, verb: "added a passkey", status: ActivityStatus.DONE });

        const response: TenantKeyResponse = { key: this.keyInfo({ ...key, lockers }) };
        return ResponseBuilder.json(response).get();
    }

    private keyInfo(key: TenantKey): TenantKeyInfo {
        return { fingerprint: key.fingerprint, encryptionPublicKey: key.encryptionPublicKey, signingPublicKey: key.signingPublicKey, lockers: key.lockers };
    }

    private async overview(tenant: Tenant, userId: string) {
        const owner = await this.db.use(User).getById(tenant.ownerId, { projection: ["email"] });
        return await this.tenantService.getOverview(tenant, owner?.email || "", userId);
    }
}
