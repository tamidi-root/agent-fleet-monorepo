import { AbstractModel, Column, DataType, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import type { Role } from "../roles";
import { Project } from "./project";
import { Tenant } from "./tenant";

//-- A project's secret (design/project-secrets-plan.md): a credential its agents use by name in their terminal, never
//-- seeing or repeating its value. Set by the tenant owner (the project's Secrets tab) or the secretary on the tenant
//-- owner's word; read by the roles ticked (the project's PM, its engineers) and by the secretary. The value is
//-- sealed for the tenant key and widened to exactly those agents by key sync.
@Model()
@Index([["tenantId", 1]])
@Index([["projectId", 1], ["name", 1]], { unique: true })
export class ProjectSecret extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Project }) })
    projectId!: string;

    @Column({ description: "Its key: an environment variable's name (PROJECT_SECRET_NAME), unique in the project; bound into the value's context", isRequired: true, textLength: 64 })
    name!: string;

    @Column({ description: "What it is for, in the clear: the agents see it beside the name", textLength: 200 })
    note?: string;

    @Column({ description: "The project's roles that read it: PROJECT_MANAGER, ENGINEER", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    roles!: Role[];

    @Column({ description: "ProjectSecretContent, sealed; context contentContext.projectSecret(tenant, project, name)", isRequired: true, dataType: DataType.OBJECT })
    value!: Envelope;

    @Column({ description: "Who set it last: the tenant owner's user id, or the secretary's agent id" })
    updatedBy?: string;
}
