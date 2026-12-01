import { describe, expect, it } from "vitest";

import { applyMemoryOp, applyMemoryOpLog, emptyMemoryState, isProvenanceRef, loadMemorySnapshot, memoryGroupOf } from "../src";

const op = (value: Record<string, unknown>) => JSON.stringify(value);

describe("an agent's memory rebuilt in the browser", () => {
    it("loads the snapshot, then replays the op logs after it", () => {
        const state = emptyMemoryState();
        loadMemorySnapshot(state, {
            format: 1,
            nodes: [
                { id: "agent:minh", type: "agent", title: "Minh", summary: "Engineer", refs: [], confidence: 0.9, status: "active", uses: 3 },
                { id: "service:billing", type: "service", title: "Billing", summary: "Old name", refs: [], status: "active" },
                { id: "x:y", type: "gossip", title: "not in the ontology" },
            ],
            edges: [{ src: "agent:minh", rel: "owns", dst: "service:billing", confidence: 0.9 }],
            vectors: { encoding: "int8", items: {} },
        });
        applyMemoryOpLog(
            state,
            [
                op({ op: "upsert_node", id: "service:billing-api", type: "service", title: "Billing API", summary: "Charges customers", refs: ['mcp:notion/notion-fetch {"id": "p1"}'], at: 5 }),
                "{broken",
                op({ op: "retire_node", id: "service:billing", reason: "duplicate", into: "service:billing-api", at: 6 }),
                op({ op: "add_edge", src: "agent:minh", rel: "likes", dst: "service:billing-api" }),
                op({ op: "add_ref", id: "service:billing-api", ref: "task:aaaaaaaaaaaaaaaaaaaaaaaa" }),
            ].join("\n"),
        );

        expect([...state.nodes.keys()]).toEqual(["agent:minh", "service:billing", "service:billing-api"]);
        expect(state.nodes.get("agent:minh")?.uses).toBe(3);
        expect(state.nodes.get("service:billing")?.status).toBe("retired");
        //-- the merge moved the relation; an unknown relation isn't one
        expect([...state.edges.values()]).toEqual([{ src: "agent:minh", rel: "owns", dst: "service:billing-api", confidence: 0.9 }]);
        expect(state.nodes.get("service:billing-api")?.refs.filter((ref) => !isProvenanceRef(ref))).toEqual(['mcp:notion/notion-fetch {"id": "p1"}']);
    });

    it("updates a node field by field and drops a removed relation", () => {
        const state = emptyMemoryState();
        applyMemoryOp(state, { op: "upsert_node", id: "decision:ship-weekly", type: "decision", title: "Ship weekly", summary: "Fridays", attrs: { decided_by: "Lan" }, at: 1 });
        applyMemoryOp(state, { op: "upsert_node", id: "decision:ship-weekly", type: "decision", status: "superseded", at: 2 });
        expect(state.nodes.get("decision:ship-weekly")).toMatchObject({ title: "Ship weekly", summary: "Fridays", attrs: { decided_by: "Lan" }, status: "superseded", updatedAt: 2 });
        applyMemoryOp(state, { op: "add_edge", src: "decision:a", rel: "supersedes", dst: "decision:ship-weekly" });
        applyMemoryOp(state, { op: "remove_edge", src: "decision:a", rel: "supersedes", dst: "decision:ship-weekly" });
        expect(state.edges.size).toBe(0);
        expect(memoryGroupOf("open_question")).toBe("claims");
    });
});
