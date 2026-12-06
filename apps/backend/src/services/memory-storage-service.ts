import { CreateBucketCommand, DeleteObjectsCommand, GetBucketVersioningCommand, GetObjectCommand, ListObjectsV2Command, ListObjectVersionsCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { AssumeRoleCommand, type AssumeRoleCommandInput, STSClient, type Tag } from "@aws-sdk/client-sts";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { AbstractLogger, Register } from "@clairejs/core";

import {
    MEMORY_MANIFEST_KEY,
    MEMORY_PROBE_AGENT,
    MEMORY_PROBE_OTHER_AGENT,
    MemoryCheckId,
    type MemoryCheck,
    type MemoryListItem,
    type MemoryManifest,
    MemoryProvider,
    type MemoryTestResponse,
    PLATFORM_MEMORY_REGION,
} from "common";

import { config } from "../config/config";
import { TtlCache } from "../helpers/ttl-cache";
import { AGENT_TAG } from "../helpers/memory-policies";
import { Errors } from "../utils/errors";

//-- Where a company's memory lives and how to reach it. Every agent session is a role session tagged with the
//-- agent's id; the role's policy (the tenant's, or the platform's) only opens that agent's folder.
export interface MemoryTarget {
    provider: MemoryProvider.PLATFORM | MemoryProvider.AWS;
    bucket: string;
    region: string;
    //-- prefix before memory/<agentId>/: "" in the tenant's bucket, tenants/<tenantId>/ in platform storage
    root: string;
    roleArn: string;
    externalId?: string;
    tenantId: string;
}

interface Credentials {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
}

//-- role sessions last an hour (role chaining); reuse them for 40 minutes so a presigned URL never outlives one
const SESSION_SECONDS = 3600;
const SESSION_REUSE_MS = 40 * 60_000;
export const PRESIGN_SECONDS = 900;

const PROBE_BODY = JSON.stringify({ check: "agent-memory access test" });

const errorName = (err: unknown) => (err instanceof Error ? err.name : "");
const statusOf = (err: unknown) => (typeof err === "object" && err && "$metadata" in err ? (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode : undefined);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

export const isAccessDenied = (err: unknown) => errorName(err) === "AccessDenied" || statusOf(err) === 403;

//-- role session names: 2–64 characters of [\w+=,.@-]
const sessionName = (agentId: string) => `agent-${agentId}`.replace(/[^\w+=,.@-]/g, "-").slice(0, 64);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Register()
export class MemoryStorageService {
    private readonly sessions = new TtlCache<Credentials>(SESSION_REUSE_MS);

    constructor(private readonly logger: AbstractLogger) {}

    //-- platform storage needs a bucket and the platform role; a local backend has neither
    get platformConfigured() {
        return !!(config.MEMORY_BUCKET_NAME && (config.MEMORY_PLATFORM_ROLE_ARN || this.localS3));
    }

    //-- local development: an S3-compatible server with static keys, no roles (no isolation to test)
    get isLocal() {
        return !!this.localS3;
    }

    private get localS3() {
        return config.MEMORY_S3_ENDPOINT && config.MEMORY_S3_ACCESS_KEY && config.MEMORY_S3_SECRET_KEY
            ? { endpoint: config.MEMORY_S3_ENDPOINT, forcePathStyle: true, credentials: { accessKeyId: config.MEMORY_S3_ACCESS_KEY, secretAccessKey: config.MEMORY_S3_SECRET_KEY } }
            : undefined;
    }

    //-- an S3 client for the platform side (usage, retention, checks); locally the S3-compatible server
    private platformClient(region: string) {
        const local = this.localS3;
        return new S3Client({ region, ...(local && local) });
    }

    get connectConfigured() {
        return !!(config.MEMORY_BROKER_ROLE_ARN && config.MEMORY_CONNECT_TEMPLATE_URL);
    }

    platformTarget(tenantId: string): MemoryTarget | undefined {
        if (!this.platformConfigured) {
            return undefined;
        }

        return {
            provider: MemoryProvider.PLATFORM,
            bucket: config.MEMORY_BUCKET_NAME!,
            region: config.MEMORY_BUCKET_REGION || PLATFORM_MEMORY_REGION,
            root: `tenants/${tenantId}/`,
            roleArn: config.MEMORY_PLATFORM_ROLE_ARN || "local",
            tenantId,
        };
    }

    //-- a company's storage, as stored on the company or on a move
    targetFor(tenant: { id: string; memoryExternalId?: string }, storage: { provider?: string; bucket?: string; location?: string; principal?: string }): MemoryTarget | undefined {
        if (storage.provider === MemoryProvider.PLATFORM) {
            return this.platformTarget(tenant.id);
        }
        if (storage.provider === MemoryProvider.AWS && storage.bucket && storage.location && storage.principal && tenant.memoryExternalId) {
            return {
                provider: MemoryProvider.AWS,
                bucket: storage.bucket,
                region: storage.location,
                root: "",
                roleArn: storage.principal,
                externalId: tenant.memoryExternalId,
                tenantId: tenant.id,
            };
        }
        return undefined;
    }

    //-- the folder of one agent, from the bucket root
    folderOf(target: MemoryTarget, agentId: string) {
        return `${target.root}memory/${agentId}/`;
    }

    private stsRegion() {
        return process.env.AWS_REGION || config.MEMORY_BUCKET_REGION || PLATFORM_MEMORY_REGION;
    }

    //-- the broker role tenants trust; its sessions assume their roles (with their ExternalId)
    private async brokerCredentials() {
        return await this.sessions.get("broker", async () => {
            if (!config.MEMORY_BROKER_ROLE_ARN) {
                throw Errors.MEMORY_UNAVAILABLE("Connecting your own storage isn't available in this environment");
            }
            return await this.assume(new STSClient({ region: this.stsRegion() }), {
                RoleArn: config.MEMORY_BROKER_ROLE_ARN,
                RoleSessionName: "agent-memory-broker",
                DurationSeconds: SESSION_SECONDS,
            });
        });
    }

    private async assume(sts: STSClient, input: AssumeRoleCommandInput): Promise<Credentials> {
        const { Credentials: credentials } = await sts.send(new AssumeRoleCommand(input));

        if (!credentials?.AccessKeyId || !credentials.SecretAccessKey || !credentials.SessionToken) {
            throw Errors.MEMORY_UNAVAILABLE("The storage role returned no credentials");
        }

        return { accessKeyId: credentials.AccessKeyId, secretAccessKey: credentials.SecretAccessKey, sessionToken: credentials.SessionToken };
    }

    //-- a role session that may only reach memory/<agentId>/ of the target
    async agentCredentials(target: MemoryTarget, agentId: string, options?: { fresh?: boolean }) {
        const key = `${target.roleArn}|${target.externalId || ""}|${target.tenantId}|${agentId}`;
        if (options?.fresh) {
            this.sessions.delete(key);
        }

        return await this.sessions.get(key, async () => {
            //-- platform storage: the Lambda's own role assumes the platform role; the tenant's role: through the broker
            const base = target.provider === MemoryProvider.AWS ? await this.brokerCredentials() : undefined;
            const tags: Tag[] = [{ Key: AGENT_TAG, Value: agentId }, ...(target.provider === MemoryProvider.PLATFORM ? [{ Key: "tenant-id", Value: target.tenantId }] : [])];

            return await this.assume(new STSClient({ region: this.stsRegion(), ...(base && { credentials: base }) }), {
                RoleArn: target.roleArn,
                RoleSessionName: sessionName(agentId),
                DurationSeconds: SESSION_SECONDS,
                Tags: tags,
                ...(target.externalId && { ExternalId: target.externalId }),
            });
        });
    }

    //-- Presigned URLs are used by agents and browsers with bodies the SDK never sees: no SDK checksums in them (the SDK
    //-- would otherwise sign a CRC32 of an empty body into every PUT URL and the real upload would fail with BadDigest).
    private async clientFor(target: MemoryTarget, agentId: string) {
        const checksums = { requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" } as const;
        const local = target.provider === MemoryProvider.PLATFORM ? this.localS3 : undefined;
        if (local) {
            await this.ensureLocalBucket(target.bucket);
            return new S3Client({ region: target.region, ...local, ...checksums });
        }
        return new S3Client({ region: target.region, credentials: await this.agentCredentials(target, agentId), ...checksums });
    }

    private localBucketReady = false;
    private async ensureLocalBucket(bucket: string) {
        if (this.localBucketReady) return;
        const s3 = this.platformClient(config.MEMORY_BUCKET_REGION || PLATFORM_MEMORY_REGION);
        await s3.send(new CreateBucketCommand({ Bucket: bucket })).catch(() => undefined);
        this.localBucketReady = true;
    }

    //-- `size`: a PUT must upload exactly this many bytes (signed into the link)
    async presign(target: MemoryTarget, agentId: string, method: "PUT" | "GET", key: string, size?: number) {
        const s3 = await this.clientFor(target, agentId);
        const Key = `${this.folderOf(target, agentId)}${key}`;
        const command = method === "PUT" ? new PutObjectCommand({ Bucket: target.bucket, Key, ...(size !== undefined && { ContentLength: size }) }) : new GetObjectCommand({ Bucket: target.bucket, Key });
        return { url: await getSignedUrl(s3, command, { expiresIn: PRESIGN_SECONDS }), expiresAt: Date.now() + PRESIGN_SECONDS * 1000 };
    }

    //-- many links with one client (for a company's own AWS, one role session rather than one per object)
    async presignMany(target: MemoryTarget, agentId: string, method: "PUT" | "GET", keys: string[]) {
        const s3 = await this.clientFor(target, agentId);
        const folder = this.folderOf(target, agentId);
        return await Promise.all(
            keys.map(async (key) => {
                const Key = `${folder}${key}`;
                const command = method === "PUT" ? new PutObjectCommand({ Bucket: target.bucket, Key }) : new GetObjectCommand({ Bucket: target.bucket, Key });
                return { key, url: await getSignedUrl(s3, command, { expiresIn: PRESIGN_SECONDS }) };
            }),
        );
    }

    async list(target: MemoryTarget, agentId: string, prefix: string, after?: string): Promise<{ items: MemoryListItem[]; truncated: boolean }> {
        const s3 = await this.clientFor(target, agentId);
        const folder = this.folderOf(target, agentId);
        const result = await s3.send(
            new ListObjectsV2Command({ Bucket: target.bucket, Prefix: `${folder}${prefix}`, MaxKeys: 1000, ...(after && { StartAfter: `${folder}${after}` }) }),
        );

        return {
            items: (result.Contents || []).filter((item) => item.Key).map((item) => ({ key: item.Key!.slice(folder.length), size: item.Size || 0 })),
            truncated: !!result.IsTruncated,
        };
    }

    async getManifest(target: MemoryTarget, agentId: string): Promise<{ manifest?: MemoryManifest; etag?: string }> {
        const s3 = await this.clientFor(target, agentId);
        try {
            const result = await s3.send(new GetObjectCommand({ Bucket: target.bucket, Key: `${this.folderOf(target, agentId)}${MEMORY_MANIFEST_KEY}` }));
            const text = (await result.Body?.transformToString()) || "";
            return { manifest: JSON.parse(text) as MemoryManifest, etag: result.ETag };
        } catch (err) {
            if (errorName(err) === "NoSuchKey" || statusOf(err) === 404) {
                return {};
            }
            throw err;
        }
    }

    //-- compare-and-swap: replaces the manifest only if it is still the one the agent read
    async putManifest(target: MemoryTarget, agentId: string, manifest: MemoryManifest, ifMatch?: string) {
        const s3 = await this.clientFor(target, agentId);
        try {
            const result = await s3.send(
                new PutObjectCommand({
                    Bucket: target.bucket,
                    Key: `${this.folderOf(target, agentId)}${MEMORY_MANIFEST_KEY}`,
                    Body: JSON.stringify(manifest),
                    ContentType: "application/json",
                    ...(ifMatch ? { IfMatch: ifMatch } : { IfNoneMatch: "*" }),
                }),
            );
            return result.ETag;
        } catch (err) {
            if (statusOf(err) === 412 || errorName(err) === "PreconditionFailed" || statusOf(err) === 409) {
                throw Errors.MEMORY_MANIFEST_CHANGED("The manifest changed since it was read");
            }
            throw err;
        }
    }

    //-- Creates an object only if it isn't there yet (a shared layer's next op: two writers never both take a number).
    //-- `folder` is an agent's id or a shared layer's folder (memory-layer-service.ts): the session reaches only it.
    async createIfAbsent(target: MemoryTarget, folder: string, key: string, body: string) {
        const s3 = await this.clientFor(target, folder);
        try {
            await s3.send(new PutObjectCommand({ Bucket: target.bucket, Key: `${this.folderOf(target, folder)}${key}`, Body: body, ContentType: "application/json", IfNoneMatch: "*" }));
            return true;
        } catch (err) {
            if (statusOf(err) === 412 || errorName(err) === "PreconditionFailed" || statusOf(err) === 409) {
                return false;
            }
            throw err;
        }
    }

    //-- The access test: write and read the probe agent's folder, then make sure the same session can't write
    //-- another agent's folder, and that versioning is on. `attempts` covers IAM propagation of a new role.
    async probe(target: MemoryTarget, attempts = 1): Promise<MemoryTestResponse> {
        const checks: MemoryCheck[] = [];
        let credentials: Credentials | undefined;

        for (let attempt = 1; attempt <= attempts && !credentials; attempt++) {
            try {
                credentials = await this.agentCredentials(target, MEMORY_PROBE_AGENT, { fresh: true });
            } catch (err) {
                if (attempt === attempts) {
                    checks.push({ id: MemoryCheckId.ASSUME_ROLE, ok: false, detail: messageOf(err) });
                    return { ok: false, skipped: false, checks };
                }
                await sleep(5000);
            }
        }

        checks.push({ id: MemoryCheckId.ASSUME_ROLE, ok: true });
        const s3 = new S3Client({ region: target.region, credentials });
        const own = `${this.folderOf(target, MEMORY_PROBE_AGENT)}check.json`;

        const step = async (id: MemoryCheckId, run: () => Promise<string | undefined>) => {
            try {
                const detail = await run();
                checks.push({ id, ok: !detail, ...(detail && { detail }) });
            } catch (err) {
                checks.push({ id, ok: false, detail: messageOf(err) });
            }
        };

        await step(MemoryCheckId.WRITE_OWN, async () => {
            await s3.send(new PutObjectCommand({ Bucket: target.bucket, Key: own, Body: PROBE_BODY, ContentType: "application/json" }));
            return undefined;
        });

        await step(MemoryCheckId.READ_OWN, async () => {
            const result = await s3.send(new GetObjectCommand({ Bucket: target.bucket, Key: own }));
            return (await result.Body?.transformToString()) === PROBE_BODY ? undefined : "What was read back differs from what was written";
        });

        await step(MemoryCheckId.OTHER_REFUSED, async () => {
            try {
                await s3.send(
                    new PutObjectCommand({ Bucket: target.bucket, Key: `${this.folderOf(target, MEMORY_PROBE_OTHER_AGENT)}check.json`, Body: PROBE_BODY, ContentType: "application/json" }),
                );
            } catch (err) {
                if (isAccessDenied(err)) {
                    return undefined;
                }
                throw err;
            }
            return "Another agent's folder could be written: the role's policy is broader than one agent's folder";
        });

        await step(MemoryCheckId.VERSIONING, async () => {
            const result = await s3.send(new GetBucketVersioningCommand({ Bucket: target.bucket }));
            return result.Status === "Enabled" ? undefined : "Versioning is off on the bucket";
        });

        return { ok: checks.every((check) => check.ok), skipped: false, checks };
    }

    //-- Copies one agent's folder (current versions) with that agent's sessions on both sides, from the key after
    //-- `cursor`, until done or the deadline. Returns where to continue.
    async copyAgentFolder(from: MemoryTarget, to: MemoryTarget, agentId: string, cursor: string | undefined, deadline: number) {
        const source = await this.clientFor(from, agentId);
        const destination = await this.clientFor(to, agentId);
        const fromFolder = this.folderOf(from, agentId);
        const toFolder = this.folderOf(to, agentId);
        let after = cursor;
        let copiedObjects = 0;
        let copiedBytes = 0;

        while (Date.now() < deadline) {
            const page = await source.send(new ListObjectsV2Command({ Bucket: from.bucket, Prefix: fromFolder, MaxKeys: 200, ...(after && { StartAfter: `${fromFolder}${after}` }) }));

            for (const item of page.Contents || []) {
                if (!item.Key) continue;
                if (Date.now() >= deadline) {
                    return { copiedObjects, copiedBytes, cursor: after, done: false };
                }
                const key = item.Key.slice(fromFolder.length);
                const object = await source.send(new GetObjectCommand({ Bucket: from.bucket, Key: item.Key }));
                const body = (await object.Body?.transformToByteArray()) ?? new Uint8Array();
                await destination.send(new PutObjectCommand({ Bucket: to.bucket, Key: `${toFolder}${key}`, Body: body, ...(object.ContentType && { ContentType: object.ContentType }) }));
                copiedObjects++;
                copiedBytes += body.length;
                after = key;
            }

            if (!page.IsTruncated) {
                return { copiedObjects, copiedBytes, cursor: after, done: true };
            }
        }

        return { copiedObjects, copiedBytes, cursor: after, done: false };
    }

    //-- platform storage only, with the Lambda's own role: bytes per agent folder under the tenant's memory/
    async measurePlatform(tenantId: string) {
        const target = this.platformTarget(tenantId);
        if (!target) {
            return undefined;
        }

        const s3 = this.platformClient(target.region);
        const prefix = `${target.root}memory/`;
        const byAgent = new Map<string, number>();
        let token: string | undefined;

        do {
            const page = await s3.send(new ListObjectsV2Command({ Bucket: target.bucket, Prefix: prefix, ContinuationToken: token }));
            for (const item of page.Contents || []) {
                const agentId = item.Key?.slice(prefix.length).split("/")[0];
                agentId && byAgent.set(agentId, (byAgent.get(agentId) || 0) + (item.Size || 0));
            }
            token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);

        return byAgent;
    }

    //-- platform storage only: delete one agent's folder with every version
    async purgePlatformAgent(tenantId: string, agentId: string) {
        const target = this.platformTarget(tenantId);
        if (!target) {
            return false;
        }

        const s3 = this.platformClient(target.region);
        const prefix = this.folderOf(target, agentId);
        let keyMarker: string | undefined;
        let versionMarker: string | undefined;
        let deleted = 0;

        do {
            const page = await s3.send(new ListObjectVersionsCommand({ Bucket: target.bucket, Prefix: prefix, KeyMarker: keyMarker, VersionIdMarker: versionMarker }));
            const objects = [...(page.Versions || []), ...(page.DeleteMarkers || [])]
                .filter((item) => item.Key)
                .map((item) => ({ Key: item.Key!, VersionId: item.VersionId }));

            if (objects.length) {
                await s3.send(new DeleteObjectsCommand({ Bucket: target.bucket, Delete: { Objects: objects, Quiet: true } }));
                deleted += objects.length;
            }

            keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
            versionMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
        } while (keyMarker);

        this.logger.info(`Purged ${deleted} memory objects of agent ${agentId} (tenant ${tenantId})`);
        return true;
    }
}
