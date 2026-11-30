import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";
import { createHash, randomBytes } from "crypto";

import {
    Agent,
    AgentStatus,
    AiProvider,
    AiProviderStatus,
    AiProviderType,
    type AwsPoliciesResponse,
    type ConnectAwsBody,
    type ConnectAwsResponse,
    embedsWith,
    LOCAL_EMBED_MODEL,
    MAX_EMBED_DIM,
    MEMORY_RETENTION_DAYS,
    MemoryEmbedSource,
    memoryChargeCents,
    MemoryProvider,
    MemoryStatus,
    type MemoryTestResponse,
    MemoryUsage,
    PLATFORM_MEMORY_REGION,
    PROVIDER_EMBED_MODELS,
    type SaveEmbeddingBody,
    type SaveMemoryBody,
    type SettingsMemory,
    type SettingsMemoryEmbedding,
    Tenant,
} from "common";

import { config, env } from "../config/config";
import { AWS_REGION, BUCKET_NAME, KMS_KEY_ARN, permissionsPolicy, ROLE_ARN, trustPolicy } from "../helpers/memory-policies";
import { Errors } from "../utils/errors";
import { ActivityService } from "./activity-service";
import type { TenantUpdate } from "./company-settings-service";
import { type MemoryTarget, MemoryStorageService } from "./memory-storage-service";

const DAY_MS = 86_400_000;
const CONNECT_TOKEN_MS = DAY_MS;
//-- a new role takes a few seconds to be assumable: retry the stack's access test for about 40 seconds
const STACK_PROBE_ATTEMPTS = 8;
const MODEL_PATTERN = /^[A-Za-z0-9._:/@-]{1,128}$/;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const isProvider = (value?: string): value is MemoryProvider => Object.values<string>(MemoryProvider).includes(value || "");
const isEmbedSource = (value?: string): value is MemoryEmbedSource => Object.values<string>(MemoryEmbedSource).includes(value || "");
const isAiProvider = (value?: string): value is AiProviderType => Object.values<string>(AiProviderType).includes(value || "");

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);

//-- CloudFormation custom resource request, delivered through SNS (design/memory-settings-plan.md §4)
export interface StackRequest {
    RequestType: "Create" | "Update" | "Delete";
    ResponseURL: string;
    StackId: string;
    RequestId: string;
    LogicalResourceId: string;
    PhysicalResourceId?: string;
    ResourceProperties?: Record<string, string | undefined>;
}

const PHYSICAL_PREFIX = "agent-memory.";

@Register()
export class MemoryService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly storage: MemoryStorageService,
        private readonly activityService: ActivityService,
    ) {
        super(db);
    }

    statusOf(tenant: Tenant): MemoryStatus {
        if (!isProvider(tenant.memoryProvider)) {
            return MemoryStatus.NOT_SET;
        }
        if (tenant.memoryDisconnectedAt) {
            return MemoryStatus.DISCONNECTED;
        }
        return tenant.memoryVerifiedAt || tenant.memoryProvider === MemoryProvider.PLATFORM ? MemoryStatus.ACTIVE : MemoryStatus.NOT_CHECKED;
    }

    //-- storage can be set (or set again) unless one is working: moving memory comes later
    private requireSettable(tenant: Tenant) {
        if (this.statusOf(tenant) === MemoryStatus.ACTIVE) {
            throw Errors.BAD_USER_INPUT("Memory storage is already set. Moving memory to another storage isn't available yet.");
        }
    }

    embeddingOf(tenant: Tenant): SettingsMemoryEmbedding {
        if (tenant.memoryEmbedSource === MemoryEmbedSource.PROVIDER && isAiProvider(tenant.memoryEmbedProvider) && tenant.memoryEmbedModel && tenant.memoryEmbedDim) {
            return { source: MemoryEmbedSource.PROVIDER, provider: tenant.memoryEmbedProvider, model: tenant.memoryEmbedModel, dim: tenant.memoryEmbedDim };
        }
        return { source: MemoryEmbedSource.LOCAL, ...LOCAL_EMBED_MODEL };
    }

    //-- the storage agents of this company use; undefined until it is set and working
    targetOf(tenant: Tenant): MemoryTarget | undefined {
        if (this.statusOf(tenant) !== MemoryStatus.ACTIVE) {
            return undefined;
        }

        if (tenant.memoryProvider === MemoryProvider.PLATFORM) {
            return this.storage.platformTarget(tenant.id);
        }

        if (tenant.memoryProvider === MemoryProvider.AWS && tenant.memoryBucket && tenant.memoryLocation && tenant.memoryPrincipal && tenant.memoryExternalId) {
            return this.awsTarget(tenant, { bucket: tenant.memoryBucket, region: tenant.memoryLocation, roleArn: tenant.memoryPrincipal });
        }

        return undefined;
    }

    private awsTarget(tenant: Tenant, storage: { bucket: string; region: string; roleArn: string }): MemoryTarget {
        if (!tenant.memoryExternalId) {
            throw Errors.BAD_USER_INPUT("Get the role policies first: they carry your ExternalId");
        }
        return { provider: MemoryProvider.AWS, bucket: storage.bucket, region: storage.region, root: "", roleArn: storage.roleArn, externalId: tenant.memoryExternalId, tenantId: tenant.id };
    }

    async getSettings(tenant: Tenant, tx?: ITransaction): Promise<SettingsMemory> {
        const provider = isProvider(tenant.memoryProvider) ? tenant.memoryProvider : undefined;
        const agents = await this.db.use(Agent, tx).getRecords(
            { _and: [{ _eq: { tenantId: tenant.id } }, { _neq: { status: AgentStatus.DELETED } }] },
            { projection: ["id", "name", "role", "memoryVersion", "memoryNodes", "memoryBytes", "memorySyncedAt"], order: [{ createdAt: "asc" }] },
        );

        return {
            provider,
            status: this.statusOf(tenant),
            ...(provider !== MemoryProvider.PLATFORM && {
                bucket: tenant.memoryBucket,
                principal: tenant.memoryPrincipal,
                extra: tenant.memoryExtra,
            }),
            location: tenant.memoryLocation,
            verifiedAt: tenant.memoryVerifiedAt,
            disconnectedAt: tenant.memoryDisconnectedAt,
            connectAvailable: this.storage.connectConfigured,
            platformRegion: config.MEMORY_BUCKET_REGION || PLATFORM_MEMORY_REGION,
            ...(provider === MemoryProvider.PLATFORM && {
                usage: { bytes: tenant.memoryUsageBytes || 0, measuredAt: tenant.memoryUsageAt, monthCents: await this.monthCents(tenant.id, Date.now(), tx) },
            }),
            embedding: this.embeddingOf(tenant),
            agents: agents.map((agent) => ({
                agentId: agent.id,
                name: agent.name,
                role: agent.role,
                version: agent.memoryVersion,
                nodes: agent.memoryNodes,
                bytes: agent.memoryBytes,
                syncedAt: agent.memorySyncedAt,
            })),
        };
    }

    //-- the month's charge so far: the average over the whole month (days not measured yet count as 0)
    async monthCents(tenantId: string, now: number, tx?: ITransaction) {
        const date = new Date(now);
        const month = dayOf(now).slice(0, 7);
        const daysInMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
        const days = await this.db.use(MemoryUsage, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _regex: { day: `^${month}-` } }] }, { projection: ["bytes"] });
        return memoryChargeCents(days.reduce((sum, day) => sum + day.bytes, 0) / daysInMonth);
    }

    private async externalIdOf(tenant: Tenant, tx?: ITransaction) {
        if (tenant.memoryExternalId) {
            return tenant.memoryExternalId;
        }
        const externalId = randomBytes(18).toString("hex");
        await this.db.use(Tenant, tx).updateById(tenant.id, { memoryExternalId: externalId });
        tenant.memoryExternalId = externalId;
        return externalId;
    }

    private validateAws(body: { bucket?: string; location?: string; principal?: string; extra?: string }, options: { role: boolean }) {
        const bucket = body.bucket?.trim() || "";
        const region = body.location?.trim() || "";
        const roleArn = body.principal?.trim() || "";
        const kmsKeyArn = body.extra?.trim() || undefined;

        if (!BUCKET_NAME.test(bucket)) {
            throw Errors.BAD_USER_INPUT("Bucket names are 3–63 lowercase letters, digits, dots and hyphens");
        }
        if (!AWS_REGION.test(region)) {
            throw Errors.BAD_USER_INPUT("That is not an AWS region, e.g. ap-southeast-1");
        }
        if (options.role && !ROLE_ARN.test(roleArn)) {
            throw Errors.BAD_USER_INPUT("The role ARN looks like arn:aws:iam::123456789012:role/agent-memory");
        }
        if (kmsKeyArn && !KMS_KEY_ARN.test(kmsKeyArn)) {
            throw Errors.BAD_USER_INPUT("The KMS key is its ARN, e.g. arn:aws:kms:ap-southeast-1:123456789012:key/…");
        }

        return { bucket, region, roleArn, kmsKeyArn };
    }

    //-- the access test, on given storage or the active one; platform storage is skipped where there is no bucket
    async test(tenant: Tenant, storage?: SaveMemoryBody): Promise<MemoryTestResponse> {
        const provider = storage?.provider ?? (isProvider(tenant.memoryProvider) ? tenant.memoryProvider : undefined);

        if (provider === MemoryProvider.PLATFORM) {
            const target = this.storage.platformTarget(tenant.id);
            if (target) {
                return await this.storage.probe(target);
            }
            //-- only a local backend has no platform bucket; a deployed one is missing its MemoryStack
            if (env !== "local") {
                throw Errors.MEMORY_UNAVAILABLE("Platform storage isn't set up in this environment yet");
            }
            return { ok: true, skipped: true, checks: [] };
        }

        if (provider !== MemoryProvider.AWS) {
            throw Errors.BAD_USER_INPUT("Only platform storage and AWS S3 are available");
        }

        const aws = storage
            ? this.validateAws(storage, { role: true })
            : this.validateAws({ bucket: tenant.memoryBucket, location: tenant.memoryLocation, principal: tenant.memoryPrincipal, extra: tenant.memoryExtra }, { role: true });
        const result = await this.storage.probe(this.awsTarget(tenant, aws));

        //-- a passing test of the active storage refreshes its check
        if (!storage && result.ok && this.statusOf(tenant) !== MemoryStatus.DISCONNECTED) {
            await this.db.use(Tenant).updateById(tenant.id, { memoryVerifiedAt: Date.now() });
        }

        return result;
    }

    private failure(result: MemoryTestResponse) {
        const failed = result.checks.find((check) => !check.ok);
        return `The access test failed (${failed?.id || "unknown"}): ${failed?.detail || "no detail"}`;
    }

    //-- Platform storage, or the tenant's AWS storage set up by hand. Refused when the access test fails.
    async save(tenant: Tenant, actor: { id: string; email: string }, body: SaveMemoryBody, tx: ITransaction) {
        this.requireSettable(tenant);
        let update: TenantUpdate;

        if (body.provider === MemoryProvider.PLATFORM) {
            const result = await this.test(tenant, body);
            if (!result.ok) {
                throw Errors.BAD_USER_INPUT(this.failure(result));
            }
            update = {
                memoryProvider: MemoryProvider.PLATFORM,
                memoryBucket: null,
                memoryLocation: config.MEMORY_BUCKET_REGION || PLATFORM_MEMORY_REGION,
                memoryPrincipal: null,
                memoryExtra: null,
                memoryVerifiedAt: result.skipped ? null : Date.now(),
                memoryDisconnectedAt: null,
                memoryStackId: null,
                memoryConnectionHash: null,
            };
        } else if (body.provider === MemoryProvider.AWS) {
            const aws = this.validateAws(body, { role: true });
            const result = await this.storage.probe(this.awsTarget(tenant, aws));
            if (!result.ok) {
                throw Errors.BAD_USER_INPUT(this.failure(result));
            }
            update = {
                memoryProvider: MemoryProvider.AWS,
                memoryBucket: aws.bucket,
                memoryLocation: aws.region,
                memoryPrincipal: aws.roleArn,
                memoryExtra: aws.kmsKeyArn ?? null,
                memoryVerifiedAt: Date.now(),
                memoryDisconnectedAt: null,
                memoryStackId: null,
                memoryConnectionHash: null,
            };
        } else {
            throw Errors.BAD_USER_INPUT("Only platform storage and AWS S3 are available");
        }

        await this.db.use(Tenant, tx).updateById(tenant.id, update as Partial<Tenant>);
        await this.activityService.log(
            {
                tenantId: tenant.id,
                actor: actor.email,
                actorUserId: actor.id,
                verb: "set memory storage to",
                object: body.provider === MemoryProvider.PLATFORM ? "Platform storage" : `AWS S3 · ${update.memoryBucket}`.slice(0, 256),
            },
            tx,
        );
    }

    async policies(tenant: Tenant, body: { bucket: string; extra?: string }): Promise<AwsPoliciesResponse> {
        if (!config.MEMORY_BROKER_ROLE_ARN) {
            throw Errors.MEMORY_UNAVAILABLE("Connecting your own storage isn't available in this environment");
        }
        const bucket = body.bucket.trim();
        const kmsKeyArn = body.extra?.trim() || undefined;
        if (!BUCKET_NAME.test(bucket)) {
            throw Errors.BAD_USER_INPUT("Bucket names are 3–63 lowercase letters, digits, dots and hyphens");
        }
        if (kmsKeyArn && !KMS_KEY_ARN.test(kmsKeyArn)) {
            throw Errors.BAD_USER_INPUT("The KMS key is its ARN, e.g. arn:aws:kms:ap-southeast-1:123456789012:key/…");
        }

        const externalId = await this.externalIdOf(tenant);
        return {
            externalId,
            platformRoleArn: config.MEMORY_BROKER_ROLE_ARN,
            trustPolicy: JSON.stringify(trustPolicy(config.MEMORY_BROKER_ROLE_ARN, externalId), null, 2),
            permissionsPolicy: JSON.stringify(permissionsPolicy(bucket, kmsKeyArn), null, 2),
        };
    }

    //-- The quick-create link: AWS creates the role (and the bucket) and the stack reports back (handleStack).
    async connect(tenant: Tenant, body: ConnectAwsBody): Promise<ConnectAwsResponse> {
        this.requireSettable(tenant);
        if (!this.storage.connectConfigured) {
            throw Errors.MEMORY_UNAVAILABLE("Connecting your own storage isn't available in this environment");
        }

        const aws = this.validateAws(body, { role: false });
        const externalId = await this.externalIdOf(tenant);
        const token = randomBytes(24).toString("base64url");
        const expiresAt = Date.now() + CONNECT_TOKEN_MS;
        await this.db.use(Tenant).updateById(tenant.id, { memoryConnectTokenHash: sha256(token), memoryConnectExpiresAt: expiresAt });

        const params = new URLSearchParams({
            templateURL: config.MEMORY_CONNECT_TEMPLATE_URL!,
            stackName: `agent-memory-${tenant.id.slice(-6)}`,
            param_ExternalId: externalId,
            param_ConnectToken: token,
            param_BucketName: aws.bucket,
            param_CreateBucket: body.createBucket ? "true" : "false",
            param_KmsKeyArn: aws.kmsKeyArn || "",
        });

        return {
            url: `https://${aws.region}.console.aws.amazon.com/cloudformation/home?region=${aws.region}#/stacks/create/review?${params.toString()}`,
            expiresAt,
        };
    }

    async saveEmbedding(tenant: Tenant, actor: { id: string; email: string }, body: SaveEmbeddingBody, tx: ITransaction) {
        let update: TenantUpdate;
        let label: string;

        if (body.source === MemoryEmbedSource.LOCAL) {
            update = { memoryEmbedSource: MemoryEmbedSource.LOCAL, memoryEmbedProvider: null, memoryEmbedModel: LOCAL_EMBED_MODEL.model, memoryEmbedDim: LOCAL_EMBED_MODEL.dim };
            label = `local · ${LOCAL_EMBED_MODEL.model}`;
        } else if (isEmbedSource(body.source) && body.provider) {
            const type = body.provider;
            if (!embedsWith(type)) {
                throw Errors.BAD_USER_INPUT("Anthropic has no embeddings API");
            }
            const provider = await this.db.use(AiProvider, tx).getOne({ _eq: { tenantId: tenant.id, type } }, { projection: ["status"] });
            if (!provider) {
                throw Errors.BAD_USER_INPUT("Add this AI provider first");
            }
            if (provider.status !== AiProviderStatus.VALID) {
                throw Errors.BAD_USER_INPUT("This provider's key failed its last check");
            }

            const model = body.model?.trim() || "";
            const known = PROVIDER_EMBED_MODELS[type]?.find((option) => option.model === model);
            const dim = known ? known.dim : body.dim;
            if (type !== AiProviderType.LITELLM && !known) {
                throw Errors.BAD_USER_INPUT("Pick one of the listed embedding models");
            }
            if (!MODEL_PATTERN.test(model)) {
                throw Errors.BAD_USER_INPUT("Model ids are letters, digits and . _ : / @ -");
            }
            if (!dim || !Number.isInteger(dim) || dim < 1 || dim > MAX_EMBED_DIM) {
                throw Errors.BAD_USER_INPUT(`The dimension is a whole number from 1 to ${MAX_EMBED_DIM}`);
            }
            update = { memoryEmbedSource: MemoryEmbedSource.PROVIDER, memoryEmbedProvider: type, memoryEmbedModel: model, memoryEmbedDim: dim };
            label = `${type.toLowerCase()} · ${model}`;
        } else {
            throw Errors.BAD_USER_INPUT("Pick the AI provider for embeddings");
        }

        await this.db.use(Tenant, tx).updateById(tenant.id, update as Partial<Tenant>);
        await this.activityService.log({ tenantId: tenant.id, actor: actor.email, actorUserId: actor.id, verb: "set memory embeddings to", object: label.slice(0, 256) }, tx);
    }

    //-- A CloudFormation request from the quick-create stack (through SNS). Create / Update: check the token or
    //-- the connection secret, run the access test, save. Delete: mark the storage disconnected. Always answers.
    async handleStack(request: StackRequest) {
        let status: "SUCCESS" | "FAILED" = "SUCCESS";
        let reason = "";
        let physicalId = request.PhysicalResourceId || `${PHYSICAL_PREFIX}failed`;

        try {
            if (request.RequestType === "Delete") {
                await this.disconnect(request);
            } else {
                physicalId = await this.connectFromStack(request);
            }
        } catch (err) {
            status = "FAILED";
            reason = (err instanceof Error ? err.message : String(err)).slice(0, 500);
            this.logger.warn(`Memory stack ${request.RequestType} failed: ${reason}`, request.StackId);
        }

        const response = await fetch(request.ResponseURL, {
            method: "PUT",
            headers: { "content-type": "" },
            body: JSON.stringify({
                Status: status,
                Reason: reason || "OK",
                PhysicalResourceId: physicalId,
                StackId: request.StackId,
                RequestId: request.RequestId,
                LogicalResourceId: request.LogicalResourceId,
            }),
        });

        if (!response.ok) {
            this.logger.error(`CloudFormation did not take the memory stack response: ${response.status}`, request.StackId);
        }
    }

    private async tenantByConnection(physicalId?: string) {
        const secret = physicalId?.startsWith(PHYSICAL_PREFIX) ? physicalId.slice(PHYSICAL_PREFIX.length) : undefined;
        return secret ? await this.db.use(Tenant).getOne({ _eq: { memoryConnectionHash: sha256(secret) } }) : undefined;
    }

    private async connectFromStack(request: StackRequest) {
        const props = request.ResourceProperties || {};
        const isCreate = request.RequestType === "Create";
        const tenant = isCreate
            ? props.ConnectToken && (await this.db.use(Tenant).getOne({ _eq: { memoryConnectTokenHash: sha256(props.ConnectToken) } }))
            : await this.tenantByConnection(request.PhysicalResourceId);

        if (!tenant) {
            throw new Error(isCreate ? "This setup link is not valid. Start again from the console." : "This stack is not connected to a company");
        }
        if (isCreate && (!tenant.memoryConnectExpiresAt || tenant.memoryConnectExpiresAt < Date.now())) {
            throw new Error("This setup link has expired. Start again from the console.");
        }
        if (!tenant.memoryExternalId || props.ExternalId !== tenant.memoryExternalId) {
            throw new Error("The ExternalId does not match the company's");
        }
        if (isCreate) {
            this.requireSettable(tenant);
        }

        const aws = this.validateAws({ bucket: props.BucketName, location: props.Region, principal: props.RoleArn, extra: props.KmsKeyArn }, { role: true });
        const result = await this.storage.probe(this.awsTarget(tenant, aws), STACK_PROBE_ATTEMPTS);
        if (!result.ok) {
            throw new Error(this.failure(result));
        }

        const secret = isCreate ? randomBytes(24).toString("base64url") : request.PhysicalResourceId!.slice(PHYSICAL_PREFIX.length);
        const update: TenantUpdate = {
            memoryProvider: MemoryProvider.AWS,
            memoryBucket: aws.bucket,
            memoryLocation: aws.region,
            memoryPrincipal: aws.roleArn,
            memoryExtra: aws.kmsKeyArn ?? null,
            memoryVerifiedAt: Date.now(),
            memoryDisconnectedAt: null,
            memoryStackId: request.StackId.slice(0, 512),
            memoryConnectionHash: sha256(secret),
            memoryConnectTokenHash: null,
            memoryConnectExpiresAt: null,
        };
        await this.db.use(Tenant).updateById(tenant.id, update as Partial<Tenant>);

        if (isCreate) {
            await this.activityService.log({ tenantId: tenant.id, actor: "AWS", verb: "connected memory storage", object: `AWS S3 · ${aws.bucket}`.slice(0, 256) });
        }

        return `${PHYSICAL_PREFIX}${secret}`;
    }

    private async disconnect(request: StackRequest) {
        const tenant = await this.tenantByConnection(request.PhysicalResourceId);

        //-- not ours (a failed create, or a storage set again since): nothing to do
        if (!tenant || tenant.memoryStackId !== request.StackId.slice(0, 512)) {
            return;
        }

        await this.db.use(Tenant).updateById(tenant.id, { memoryDisconnectedAt: Date.now() });
        await this.activityService.log({ tenantId: tenant.id, actor: "AWS", verb: "disconnected memory storage", object: `AWS S3 · ${tenant.memoryBucket || ""}`.slice(0, 256) });
    }

    //-- daily: bytes in platform storage per company and agent, for the monthly charge
    async measureUsage(now = Date.now()) {
        if (!this.storage.platformConfigured) {
            return 0;
        }

        const tenants = await this.db.use(Tenant).getRecords({ _eq: { memoryProvider: MemoryProvider.PLATFORM } }, { projection: ["id"] });
        const day = dayOf(now);

        for (const tenant of tenants) {
            const byAgent = await this.storage.measurePlatform(tenant.id);
            if (!byAgent) {
                continue;
            }

            const bytes = [...byAgent.values()].reduce((sum, value) => sum + value, 0);
            const existing = await this.db.use(MemoryUsage).getOne({ _eq: { tenantId: tenant.id, day } }, { projection: ["id"] });
            if (existing) {
                await this.db.use(MemoryUsage).updateById(existing.id, { bytes });
            } else {
                await this.db.use(MemoryUsage).createOne({ tenantId: tenant.id, day, bytes });
            }

            await this.db.use(Tenant).updateById(tenant.id, { memoryUsageBytes: bytes, memoryUsageAt: now });
            const agents = await this.db.use(Agent).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "memoryBytes"] });
            for (const agent of agents) {
                const agentBytes = byAgent.get(agent.id) || 0;
                agent.memoryBytes !== agentBytes && (await this.db.use(Agent).updateById(agent.id, { memoryBytes: agentBytes }));
            }
        }

        return tenants.length;
    }

    //-- daily: platform storage of agents deleted more than 90 days ago is deleted with every version.
    //-- The tenant's own storage is never deleted from here.
    async purgeExpired(now = Date.now()) {
        if (!this.storage.platformConfigured) {
            return 0;
        }

        const agents = await this.db.use(Agent).getRecords(
            { _and: [{ _eq: { status: AgentStatus.DELETED } }, { _lt: { deletedAt: now - MEMORY_RETENTION_DAYS * DAY_MS } }, { _eq: { memoryPurgedAt: undefined } }] },
            { projection: ["id", "tenantId"], limit: 200 },
        );
        let purged = 0;

        for (const agent of agents) {
            const tenant = await this.db.use(Tenant).getById(agent.tenantId, { projection: ["memoryProvider"] });
            if (tenant?.memoryProvider === MemoryProvider.PLATFORM) {
                await this.storage.purgePlatformAgent(agent.tenantId, agent.id);
                purged++;
            }
            await this.db.use(Agent).updateById(agent.id, { memoryPurgedAt: now });
        }

        return purged;
    }
}
