import { describe, expect, it } from "vitest";

import type { AbstractLogger } from "@clairejs/core";
import type { AbstractDbAdapter } from "@clairejs/orm";
import { Agent, AgentChannel, AgentChannelProvider, AgentChannelScope, AgentChannelStatus, AgentSignalKind, AgentStatus, type Envelope } from "common";

import { AgentChannelService } from "../src/services/agent-channel-service";
import { AgentWakeService } from "../src/services/realtime/agent-wake-service";
import type { SocketRegistryService } from "../src/services/realtime/realtime-event-service";

type Row = Record<string, unknown> & { id: string };
type Where = { _eq?: Record<string, unknown>; _neq?: Record<string, unknown>; _and?: Where[] };

const matches = (row: Row, where?: Where): boolean =>
    Object.entries(where?._eq || {}).every(([key, value]) => row[key] === value) &&
    Object.entries(where?._neq || {}).every(([key, value]) => row[key] !== value) &&
    (where?._and || []).every((part) => matches(row, part));

const fakeDb = (tables: Map<unknown, Row[]>) =>
    ({
        use: (model: unknown) => {
            const rows = tables.get(model) || [];
            return {
                getRecords: async (where: Where) => rows.filter((row) => matches(row, where)),
                updateById: async (id: string, update: Record<string, unknown>) => Object.assign(rows.find((row) => row.id === id) || {}, update),
            };
        },
    }) as unknown as AbstractDbAdapter;

const envelope = (nonce: string, wraps = 1): Envelope => ({ v: 1, alg: "x", nonce, ct: "c", wraps: Array.from({ length: wraps }, (_, i) => ({ to: `k${i}`, enc: "e", key: "w" })) }) as unknown as Envelope;

describe("the agent's chat apps version (design/chat-socket-plan.md §11.2a)", () => {
    const channel: Row = {
        id: "c1",
        tenantId: "t1",
        agentId: "a1",
        ref: "ref-0123456789abcdef",
        provider: AgentChannelProvider.TELEGRAM,
        scope: AgentChannelScope.ALL_PROJECTS,
        projectIds: [],
        status: AgentChannelStatus.CONNECTED,
        secret: envelope("s1"),
        createdAt: 1,
    };
    const service = new AgentChannelService(fakeDb(new Map([[AgentChannel, [channel]]])));

    it("moves when who may write to the bot is set, edited, cleared or widened to the agent", async () => {
        const seen = [await service.versionFor("a1")];
        channel.access = envelope("x1");
        seen.push(await service.versionFor("a1"));
        channel.access = envelope("x2");
        seen.push(await service.versionFor("a1"));
        channel.access = envelope("x2", 2);
        seen.push(await service.versionFor("a1"));
        delete channel.access;
        seen.push(await service.versionFor("a1"));
        expect(new Set(seen.slice(0, 4)).size).toBe(4);
        expect(seen[4]).toBe(seen[0]);
    });
});

describe("CONFIG on the wake socket (design/chat-socket-plan.md §12)", () => {
    const agents: Row[] = [
        { id: "a1", tenantId: "t1", status: AgentStatus.AVAILABLE },
        { id: "a2", tenantId: "t1", status: AgentStatus.AVAILABLE },
        { id: "a3", tenantId: "t1", status: AgentStatus.DELETED },
        { id: "b1", tenantId: "t2", status: AgentStatus.AVAILABLE },
    ];
    const setup = () => {
        const sent: string[] = [];
        const wake = new AgentWakeService({} as SocketRegistryService, { warn: () => undefined } as unknown as AbstractLogger, fakeDb(new Map([[Agent, agents]])));
        //-- every agent is online here; the socket itself is PR #8's
        Object.assign(wake, {
            manager: () => ({}),
            signal: async (agentId: string, kind: AgentSignalKind) => void sent.push(`${agentId}:${kind}`),
        });
        return { wake, sent };
    };

    it("an agent's own change: that agent", async () => {
        const { wake, sent } = setup();
        await wake.configChanged({ agentIds: ["a1"] });
        expect(sent).toEqual(["a1:CONFIG"]);
    });

    it("a company-wide change: the company's agents that aren't deleted, the one that made it left out", async () => {
        const { wake, sent } = setup();
        await wake.configChanged({ tenantId: "t1" });
        expect(sent).toEqual(["a1:CONFIG", "a2:CONFIG"]);
        sent.length = 0;
        await wake.configChanged({ tenantId: "t1", except: "a1" });
        expect(sent).toEqual(["a2:CONFIG"]);
    });

    it("a platform change: every agent", async () => {
        const { wake, sent } = setup();
        await wake.configChanged({});
        expect(sent).toEqual(["a1:CONFIG", "a2:CONFIG", "b1:CONFIG"]);
    });

    it("no sockets on this platform: nothing is read or sent", async () => {
        const { wake, sent } = setup();
        Object.assign(wake, { manager: () => undefined });
        await wake.configChanged({ tenantId: "t1" });
        expect(sent).toEqual([]);
    });
});
