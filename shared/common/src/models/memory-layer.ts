import { AbstractModel, Column, DataType, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import { Project } from "./project";
import { Tenant } from "./tenant";

//-- A shared memory layer (docs/shared-memory-plan.md): the company's, or one project's. Its ops live in the company's
//-- default memory storage (memory/company/, memory/projects/<projectId>/), encrypted on the agents' computers with the
//-- layer's key; the platform only numbers them, so every reader applies them in the same order, and only its writers
//-- may add one.
@Model()
@Index([["tenantId", 1], ["projectId", 1]], { unique: true })
export class MemoryLayer extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "None: the company's layer", ...FK({ model: Project }) })
    projectId?: string;

    @Column({ description: "The last op's number: ops/1.jsonl … ops/<seq>.jsonl", isRequired: true })
    seq!: number;

    @Column({ description: "The layer's key, sealed for its readers and the tenant key (key sync adds readers)", dataType: DataType.OBJECT })
    key?: Envelope;

    @Column({ description: "The current snapshot's version (snapshots/v<n>.json)" })
    snapshotVersion?: number;

    @Column({ description: "The last op the snapshot holds: readers replay the ops after it" })
    snapshotSeq?: number;
}
