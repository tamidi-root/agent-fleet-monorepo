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
    type ConnectAwsResponse,
    embedsWith,
    MAX_EMBED_DIM,
    MEMORY_RETENTION_DAYS,
    MemoryEmbedSource,
    memoryChargeCents,
    MemoryProvider,
    MemorySetting,
    MemoryStatus,
    type MemoryTestResponse,
    MemoryUsage,
    PLATFORM_MEMORY_REGION,
    PROVIDER_EMBED_MODELS,
    type SaveEmbeddingBody,
    type SaveMemoryBody,
    type SettingsMemory,
    Tenant,
    RealtimeEventType,
} from "common";

import { RealtimeEventService } from "./realtime/realtime-event-service";
import { config, env } from "../config/config";
import { AWS_REGION, BUCKET_NAME, KMS_KEY_ARN, ROLE_ARN } from "../helpers/memory-policies";
import { embeddingOf, type EmbedFields, isMemoryProvider, LOCAL_EMBED_FIELDS, statusOf, storageLabel } from "../helpers/memory-setting";
import { Errors } from "../utils/errors";
import { ActivityService } from "./activity-service";
import type { TenantUpdate } from "./company-settings-service";
import { MemorySettingService } from "./memory-setting-service";
import { MemoryStorageService } from "./memory-storage-service";

const DAY_MS = 86_400_000;
const CONNECT_TOKEN_MS = DAY_MS;
//-- a new role takes a few seconds to be assumable: retry the stack's access test for about 40 seconds
const STACK_PROBE_ATTEMPTS = 8;
const MODEL_PATTERN = /^[A-Za-z0-9._:/@-]{1,128}$/;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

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

//-- Company → Settings → Memory: the default memory setting (storage + embeddings) for agents set up from now on.
//-- Changing it never moves anyone's memory; each agent keeps its own setting (Agent → Memory tab).
@Register()
export class MemoryService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly storage: MemoryStorageService,
        private readonly settings: MemorySettingService,
        private readonly activityService: ActivityService,
        private readonly realtime: RealtimeEventService,
    ) {
        super(db);
    }

    async getSettings(tenant: Tenant, tx?: ITransaction): Promise<SettingsMemory> {
        const setting = await this.settings.defaultOf(tenant, tx);
        const provider = isMemoryProvider(setting?.provider) ? setting.provider : undefined;

        return {
            provider,
            status: statusOf(setting),
            ...(provider === MemoryProvider.AWS && { bucket: setting?.bucket, principal: setting?.principal, extra: setting?.extra }),
            location: setting?.location,
            verifiedAt: setting?.verifiedAt,
            disconnectedAt: setting?.disconnectedAt,
            connectAvailable: this.storage.connectConfigured,
            platformRegion: config.MEMORY_BUCKET_REGION || PLATFORM_MEMORY_REGION,
            ...(provider === MemoryProvider.PLATFORM && {
                usage: { bytes: tenant.memoryUsageBytes || 0, measuredAt: tenant.memoryUsageAt, monthCents: await this.monthCents(tenant.id, Date.now(), tx) },
            }),
            embedding: embeddingOf(setting ?? LOCAL_EMBED_FIELDS),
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

    private validateAws(body: { bucket?: string; location?: string; principal?: string; extra?: string }) {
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
        if (!ROLE_ARN.test(roleArn)) {
            throw Errors.BAD_USER_INPUT("The role ARN looks like arn:aws:iam::123456789012:role/agent-memory");
        }
        if (kmsKeyArn && !KMS_KEY_ARN.test(kmsKeyArn)) {
            throw Errors.BAD_USER_INPUT("The KMS key is its ARN, e.g. arn:aws:kms:ap-southeast-1:123456789012:key/…");
        }

        return { provider: MemoryProvider.AWS, bucket, location: region, principal: roleArn, extra: kmsKeyArn };
    }

    private failure(result: MemoryTestResponse) {
        const failed = result.checks.find((check) => !check.ok);
        return `The access test failed (${failed?.id || "unknown"}): ${failed?.detail || "no detail"}`;
    }

    private async testPlatform(tenant: Tenant): Promise<MemoryTestResponse> {
        const target = this.storage.platformTarget(tenant.id);
        //-- the access test checks role isolation, which a local S3-compatible server with static keys doesn't have
        if (target && !this.storage.isLocal) {
            return await this.storage.probe(target);
        }
        //-- only a local backend has no platform bucket; a deployed one is missing its MemoryStack
        if (env !== "local") {
            throw Errors.MEMORY_UNAVAILABLE("Platform storage isn't set up in this environment yet");
        }
        return { ok: true, skipped: true, checks: [] };
    }

    //-- the access test on the default storage; a pass refreshes its check
    async test(tenant: Tenant): Promise<MemoryTestResponse> {
        const setting = await this.settings.defaultOf(tenant);
        if (setting?.provider === MemoryProvider.PLATFORM) {
            return await this.testPlatform(tenant);
        }
        if (setting?.provider !== MemoryProvider.AWS) {
            throw Errors.BAD_USER_INPUT("Set the memory storage first");
        }

        const target = this.storage.targetFor(tenant, this.validateAws(setting));
        if (!target) {
            throw Errors.BAD_USER_INPUT("The company has no ExternalId for its AWS storage");
        }
        const result = await this.storage.probe(target);
        if (result.ok && statusOf(setting) !== MemoryStatus.DISCONNECTED) {
            await this.settings.updateConnection(setting.id, { verifiedAt: Date.now() });
        }
        return result;
    }

    //-- the default storage becomes platform storage (AWS storage connects through the quick-create link). Refused when
    //-- the access test fails; nothing happens when it already is.
    async save(tenant: Tenant, actor: { id: string; email: string }, body: SaveMemoryBody, tx: ITransaction) {
        if (body.provider !== MemoryProvider.PLATFORM) {
            throw Errors.BAD_USER_INPUT("Connect your AWS storage through the AWS console link");
        }
        if ((await this.settings.defaultOf(tenant, tx))?.provider === MemoryProvider.PLATFORM) {
            return;
        }

        const result = await this.testPlatform(tenant);
        if (!result.ok) {
            throw Errors.BAD_USER_INPUT(this.failure(result));
        }

        const storage = { provider: MemoryProvider.PLATFORM, location: config.MEMORY_BUCKET_REGION || PLATFORM_MEMORY_REGION };
        const { changed } = await this.settings.changeDefault(tenant, { storage, connection: { verifiedAt: result.skipped ? null : Date.now() } }, tx);
        if (changed) {
            await this.activityService.log({ tenantId: tenant.id, actor: actor.email, actorUserId: actor.id, verb: "set memory storage to", object: storageLabel(storage) }, tx);
        }
    }

    //-- The quick-create link: AWS creates the role (and the bucket) and the stack reports back (handleStack); the storage
    //-- then becomes the default. Region, bucket and KMS key are parameters the owner can change on the AWS page.
    async connect(tenant: Tenant): Promise<ConnectAwsResponse> {
        if (!this.storage.connectConfigured) {
            throw Errors.MEMORY_UNAVAILABLE("Connecting your own storage isn't available in this environment");
        }

        const region = PLATFORM_MEMORY_REGION;
        const bucket = `agent-memory-${randomBytes(6).toString("hex")}`;
        const externalId = await this.externalIdOf(tenant);
        const token = randomBytes(24).toString("base64url");
        const expiresAt = Date.now() + CONNECT_TOKEN_MS;
        await this.db.use(Tenant).updateById(tenant.id, { memoryConnectTokenHash: sha256(token), memoryConnectExpiresAt: expiresAt });

        const params = new URLSearchParams({
            templateURL: config.MEMORY_CONNECT_TEMPLATE_URL!,
            stackName: `agent-memory-${tenant.id.slice(-6)}`,
            param_ExternalId: externalId,
            param_ConnectToken: token,
            param_BucketName: bucket,
            param_CreateBucket: "true",
        });

        return {
            url: `https://${region}.console.aws.amazon.com/cloudformation/home?region=${region}#/stacks/create/review?${params.toString()}`,
            expiresAt,
        };
    }

    //-- the embedding model for agents set up from now on; nothing happens when it doesn't change
    async saveEmbedding(tenant: Tenant, actor: { id: string; email: string }, body: SaveEmbeddingBody, tx: ITransaction) {
        let embedding: EmbedFields;

        if (body.source === MemoryEmbedSource.LOCAL) {
            embedding = LOCAL_EMBED_FIELDS;
        } else if (body.source === MemoryEmbedSource.PROVIDER && body.provider) {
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
            embedding = { embedSource: MemoryEmbedSource.PROVIDER, embedProvider: type, embedModel: model, embedDim: dim };
        } else {
            throw Errors.BAD_USER_INPUT("Pick the AI provider for embeddings");
        }

        const { changed } = await this.settings.changeDefault(tenant, { embedding }, tx);
        if (changed) {
            const label = embedding.embedProvider ? `${embedding.embedProvider.toLowerCase()} · ${embedding.embedModel}` : `local · ${embedding.embedModel}`;
            await this.activityService.log({ tenantId: tenant.id, actor: actor.email, actorUserId: actor.id, verb: "set embeddings for new agents to", object: label.slice(0, 256) }, tx);
        }
    }

    //-- A CloudFormation request from the quick-create stack (through SNS). Create / Update: check the token or the
    //-- connection secret, run the access test, save. Delete: mark the storage disconnected. Always answers.
    async handleStack(request: StackRequest) {
        let status: "SUCCESS" | "FAILED" = "SUCCESS";
        let reason = "";
        let physicalId = request.PhysicalResourceId || `${PHYSICAL_PREFIX}failed`;

        try {
            if (request.RequestType === "Delete") {
                await this.disconnect(request);
            } else if (request.RequestType === "Create") {
                physicalId = await this.connectFromStack(request);
            } else {
                await this.recheckFromStack(request);
            }
        } catch (err) {
            reason = (err instanceof Error ? err.message : String(err)).slice(0, 500);
            this.logger.warn(`Memory stack ${request.RequestType} failed: ${reason}`, request.StackId);
            //-- a Delete always succeeds, so the company can always remove its stack
            status = request.RequestType === "Delete" ? "SUCCESS" : "FAILED";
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

    //-- the records a stack connected: its Update and Delete events present the secret
    private async settingsOfStack(physicalId?: string) {
        const secret = physicalId?.startsWith(PHYSICAL_PREFIX) ? physicalId.slice(PHYSICAL_PREFIX.length) : undefined;
        return secret ? await this.db.use(MemorySetting).getRecords({ _eq: { connectionHash: sha256(secret) } }) : [];
    }

    private async connectFromStack(request: StackRequest) {
        const props = request.ResourceProperties || {};
        const tenant = props.ConnectToken ? await this.db.use(Tenant).getOne({ _eq: { memoryConnectTokenHash: sha256(props.ConnectToken) } }) : undefined;

        if (!tenant) {
            throw new Error("This setup link is not valid. Start again from the console.");
        }
        if (!tenant.memoryConnectExpiresAt || tenant.memoryConnectExpiresAt < Date.now()) {
            throw new Error("This setup link has expired. Start again from the console.");
        }
        if (!tenant.memoryExternalId || props.ExternalId !== tenant.memoryExternalId) {
            throw new Error("The ExternalId does not match the company's");
        }

        const storage = this.validateAws({ bucket: props.BucketName, location: props.Region, principal: props.RoleArn, extra: props.KmsKeyArn });
        const result = await this.storage.probe(this.storage.targetFor(tenant, storage)!, STACK_PROBE_ATTEMPTS);
        if (!result.ok) {
            throw new Error(this.failure(result));
        }

        const secret = randomBytes(24).toString("base64url");
        const connection = { stackId: request.StackId.slice(0, 512), connectionHash: sha256(secret), verifiedAt: Date.now(), disconnectedAt: null };
        const { changed } = await this.settings.changeDefault(tenant, { storage, connection });
        const usedToken: TenantUpdate = { memoryConnectTokenHash: null, memoryConnectExpiresAt: null };
        await this.db.use(Tenant).updateById(tenant.id, usedToken as Partial<Tenant>);
        await this.activityService.log({ tenantId: tenant.id, actor: "AWS", verb: changed ? "set memory storage to" : "reconnected memory storage", object: storageLabel(storage) });
        await this.realtime.publish(tenant.id, RealtimeEventType.MEMORY_SETTING);

        return `${PHYSICAL_PREFIX}${secret}`;
    }

    //-- an update of a connected stack: the role and bucket are checked again
    private async recheckFromStack(request: StackRequest) {
        const [setting] = await this.settingsOfStack(request.PhysicalResourceId);
        const tenant = setting && (await this.db.use(Tenant).getById(setting.tenantId));
        if (!setting || !tenant) {
            throw new Error("This stack is not connected to a company");
        }

        const props = request.ResourceProperties || {};
        const storage = this.validateAws({ bucket: props.BucketName, location: props.Region, principal: props.RoleArn, extra: props.KmsKeyArn });
        if (storage.bucket !== setting.bucket || storage.principal !== setting.principal || storage.location !== setting.location || (storage.extra || undefined) !== (setting.extra || undefined)) {
            throw new Error("A connected stack can't change its bucket, role or key. Connect a new storage from the console instead.");
        }

        const result = await this.storage.probe(this.storage.targetFor(tenant, storage)!, STACK_PROBE_ATTEMPTS);
        if (!result.ok) {
            throw new Error(this.failure(result));
        }
        for (const record of await this.settingsOfStack(request.PhysicalResourceId)) {
            await this.settings.updateConnection(record.id, { verifiedAt: Date.now() });
        }
    }

    //-- the stack was deleted: every record it connected is disconnected (the company default and agents on it)
    private async disconnect(request: StackRequest) {
        const records = (await this.settingsOfStack(request.PhysicalResourceId)).filter((record) => record.stackId === request.StackId.slice(0, 512));
        for (const record of records) {
            await this.settings.updateConnection(record.id, { disconnectedAt: Date.now() });
        }
        if (records[0]) {
            await this.activityService.log({ tenantId: records[0].tenantId, actor: "AWS", verb: "disconnected memory storage", object: storageLabel(records[0]) });
            await this.realtime.publish(records[0].tenantId, RealtimeEventType.MEMORY_SETTING);
        }
    }

    //-- daily: bytes in platform storage per company and agent, for the monthly charge
    async measureUsage(now = Date.now()) {
        if (!this.storage.platformConfigured) {
            return 0;
        }

        //-- companies with any agent (or default) on platform storage
        const platform = await this.db.use(MemorySetting).getRecords({ _eq: { provider: MemoryProvider.PLATFORM } }, { projection: ["id", "tenantId"] });
        const tenantIds = [...new Set(platform.map((setting) => setting.tenantId))];
        const day = dayOf(now);

        for (const tenantId of tenantIds) {
            const byAgent = await this.storage.measurePlatform(tenantId);
            if (!byAgent) {
                continue;
            }

            const bytes = [...byAgent.values()].reduce((sum, value) => sum + value, 0);
            const existing = await this.db.use(MemoryUsage).getOne({ _eq: { tenantId, day } }, { projection: ["id"] });
            if (existing) {
                await this.db.use(MemoryUsage).updateById(existing.id, { bytes });
            } else {
                await this.db.use(MemoryUsage).createOne({ tenantId, day, bytes });
            }

            await this.db.use(Tenant).updateById(tenantId, { memoryUsageBytes: bytes, memoryUsageAt: now });
            const agents = await this.db.use(Agent).getRecords({ _eq: { tenantId } }, { projection: ["id", "memoryBytes", "memorySettingId"] });
            const platformIds = new Set(platform.filter((setting) => setting.tenantId === tenantId).map((setting) => setting.id));
            for (const agent of agents) {
                //-- agents elsewhere keep the size their manifest reported
                if (!agent.memorySettingId || !platformIds.has(agent.memorySettingId)) continue;
                const agentBytes = byAgent.get(agent.id) || 0;
                agent.memoryBytes !== agentBytes && (await this.db.use(Agent).updateById(agent.id, { memoryBytes: agentBytes }));
            }
        }

        return tenantIds.length;
    }

    //-- daily: platform storage of agents deleted more than 90 days ago is deleted with every version.
    //-- A company's own storage is never deleted from here.
    async purgeExpired(now = Date.now()) {
        if (!this.storage.platformConfigured) {
            return 0;
        }

        const agents = await this.db.use(Agent).getRecords(
            { _and: [{ _eq: { status: AgentStatus.DELETED } }, { _lt: { deletedAt: now - MEMORY_RETENTION_DAYS * DAY_MS } }, { _eq: { memoryPurgedAt: undefined } }] },
            { projection: ["id", "tenantId", "memorySettingId"], limit: 200 },
        );
        let purged = 0;

        for (const agent of agents) {
            const setting = await this.settings.byId(agent.memorySettingId);
            if (setting?.provider === MemoryProvider.PLATFORM) {
                await this.storage.purgePlatformAgent(agent.tenantId, agent.id);
                purged++;
            }
            await this.db.use(Agent).updateById(agent.id, { memoryPurgedAt: now });
        }

        return purged;
    }
}
