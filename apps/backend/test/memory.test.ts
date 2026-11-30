import type { AbstractLogger } from "@clairejs/core";
import type { AbstractDbAdapter } from "@clairejs/orm";
import { afterEach, describe, expect, it, vi } from "vitest";

//-- migrations are bundled by webpack (import.meta.webpackContext); not needed here
vi.mock("../src/migrate", () => ({ runMigrations: async () => ({ message: "MIGRATION_SUCCESS" }) }));

import { GB_BYTES, memoryChargeCents, MEMORY_OBJECT_KEY } from "common";

import { requestMapper } from "../src/app-entries/lambda.entry";
import { INTERNAL_EVENT_HEADER, INTERNAL_EVENT_KEY, MEMORY_STACK_EVENT_PATH } from "../src/helpers/internal-events";
import { permissionsPolicy, trustPolicy } from "../src/helpers/memory-policies";
import type { ActivityService } from "../src/services/activity-service";
import { MemoryService } from "../src/services/memory-service";
import type { MemoryStorageService } from "../src/services/memory-storage-service";
import { SessionScope, SessionService } from "../src/services/session-service";
import type { SigningKeyService } from "../src/services/signing-key-service";

const actions = (statement: { Action: string | string[] }) => [statement.Action].flat();

describe("memory role policies", () => {
    it("only open the session's own agent folder, and never delete", () => {
        const policy = permissionsPolicy("acme-agent-memory");
        const all = policy.Statement.flatMap(actions);

        expect(policy.Statement[0].Resource).toBe("arn:aws:s3:::acme-agent-memory/memory/${aws:PrincipalTag/agent-id}/*");
        expect(all.some((action) => /Delete/.test(action))).toBe(false);
        expect(policy.Statement.some((statement) => statement.Sid === "MemoryKey")).toBe(false);
    });

    it("add the KMS key only when one is given", () => {
        const arn = "arn:aws:kms:ap-southeast-1:123456789012:key/0000aaaa-bb11-cc22-dd33-eeeeeeeeeeee";
        expect(permissionsPolicy("acme-agent-memory", arn).Statement.find((statement) => statement.Sid === "MemoryKey")?.Resource).toBe(arn);
    });

    it("trust the broker only with the company's ExternalId", () => {
        const policy = trustPolicy("arn:aws:iam::111122223333:role/staging-agent-memory-broker", "ext-1");
        expect(policy.Statement[0].Condition).toEqual({ StringEquals: { "sts:ExternalId": "ext-1" } });
        expect(policy.Statement.map((statement) => statement.Action)).toEqual(["sts:AssumeRole", "sts:TagSession"]);
    });
});

describe("memory pricing and keys", () => {
    it("charges nothing up to 1 GB, then $0.10 per GB-month", () => {
        expect(memoryChargeCents(0)).toBe(0);
        expect(memoryChargeCents(GB_BYTES)).toBe(0);
        expect(memoryChargeCents(1.5 * GB_BYTES)).toBe(5);
        expect(memoryChargeCents(11 * GB_BYTES)).toBe(100);
    });

    it("accepts only op logs and snapshots in the agent's folder", () => {
        expect(MEMORY_OBJECT_KEY.test("ops/000123.jsonl")).toBe(true);
        expect(MEMORY_OBJECT_KEY.test("snapshots/v12.json")).toBe(true);
        expect(MEMORY_OBJECT_KEY.test("../other-agent/ops/1.jsonl")).toBe(false);
        expect(MEMORY_OBJECT_KEY.test("manifest.json")).toBe(false);
    });
});

describe("agent sessions", () => {
    const signingKeys = { getSecret: async () => "test-secret" } as Pick<SigningKeyService, "getSecret"> as SigningKeyService;
    const service = new SessionService({} as AbstractDbAdapter, signingKeys);

    it("are issued for one agent on one computer", async () => {
        const { token } = await service.generateAgentToken({ id: "a1", tenantId: "t1", computerId: "c1" });
        expect(await service.decodeAccessToken(token)).toMatchObject({ id: "a1", tenantId: "t1", computerId: "c1", scope: SessionScope.AGENT });
    });
});

describe("lambda entry", () => {
    it("maps SNS events to the internal memory stack route with the process key", () => {
        const mapped = requestMapper({ Records: [{ EventSource: "aws:sns", Sns: { TopicArn: "arn:aws:sns:ap-southeast-1:1:topic", Message: "{}" } }] });
        expect(mapped).toMatchObject({
            method: "post",
            rawPath: MEMORY_STACK_EVENT_PATH,
            headers: { [INTERNAL_EVENT_HEADER]: INTERNAL_EVENT_KEY },
            body: { topicArn: "arn:aws:sns:ap-southeast-1:1:topic", message: "{}" },
        });
    });
});

describe("memory stack requests", () => {
    const logger = { warn: () => undefined, error: () => undefined, info: () => undefined } as unknown as AbstractLogger;
    //-- no company matches any token or connection secret
    const db = { use: () => ({ getOne: async () => undefined }) } as unknown as AbstractDbAdapter;
    const service = new MemoryService(db, logger, {} as MemoryStorageService, {} as ActivityService);
    const request = { ResponseURL: "https://cfn.example/response", StackId: "stack-1", RequestId: "r1", LogicalResourceId: "Connect" };

    const answer = () => {
        const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
        vi.stubGlobal("fetch", fetchMock);
        return () => {
            const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
            return { url, init, body: JSON.parse(String(init.body)) };
        };
    };

    afterEach(() => vi.unstubAllGlobals());

    it("fail a create with an unknown setup link", async () => {
        const sent = answer();
        await service.handleStack({ ...request, RequestType: "Create", ResourceProperties: { ConnectToken: "nope" } });
        const { url, init, body } = sent();

        expect(url).toBe("https://cfn.example/response");
        expect(init.method).toBe("PUT");
        expect(body).toMatchObject({ Status: "FAILED", StackId: "stack-1", RequestId: "r1", LogicalResourceId: "Connect" });
        expect(body.Reason).toMatch(/not valid/);
    });

    it("always let a delete succeed, so the tenant can remove the stack", async () => {
        const sent = answer();
        await service.handleStack({ ...request, RequestType: "Delete", PhysicalResourceId: "agent-memory.failed" });
        expect(sent().body).toMatchObject({ Status: "SUCCESS", PhysicalResourceId: "agent-memory.failed" });
    });
});
