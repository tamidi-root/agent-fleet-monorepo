import { Data, DataType, ElementDto, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { Role } from "../roles";

//-- A project's secrets (design/project-secrets-plan.md): on the project's Secrets tab (the tenant owner), and for the
//-- agents' runtime (the readers; the secretary reads every one and may set them on the tenant owner's word).

//-- the roles that may be ticked (the secretary always reads)
export const PROJECT_SECRET_ROLES: readonly Role[] = [Role.PROJECT_MANAGER, Role.ENGINEER];

@Data()
export class ProjectSecretInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    projectId!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({})
    note?: string;

    @Field({ description: "PROJECT_MANAGER, ENGINEER", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    roles!: Role[];

    @Field({ description: "Who set it last: the secretary's name; unset: the tenant owner" })
    updatedByAgent?: string;

    @Field({ isRequired: true, isTimestamp: true })
    updatedAt!: number;
}

@Data()
export class ProjectSecretListResponse {
    @Field({ isRequired: true, ...ElementDto(ProjectSecretInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    secrets!: ProjectSecretInfo[];
}

//-- added: every field; changed: the name stays (the value is bound to it), the value only when replaced
@Data()
export class SaveProjectSecretBody {
    @Field({ description: "PROJECT_SECRET_NAME; ignored on a change", isRequired: true, textLength: 64 })
    name!: string;

    @Field({ textLength: 200 })
    note?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    roles!: Role[];

    @Field({ description: "ProjectSecretContent sealed under contentContext.projectSecret(tenant, project, name); required to add, unset keeps it", ...ElementDto(Envelope) })
    value?: Envelope;
}

//-- the runtime --------------------------------------------------------------------------------------------------------

@Data()
export class RuntimeProjectSecret {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    projectId!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({})
    note?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    roles!: Role[];

    @Field({ description: "Only for an agent that reads it: its role ticked on a project it is on, or the secretary", ...ElementDto(Envelope) })
    value?: Envelope;

    @Field({ description: "Who set it last: the secretary's name; unset: the tenant owner" })
    updatedByAgent?: string;

    @Field({ isRequired: true, isTimestamp: true })
    updatedAt!: number;
}

//-- the secretary's: a project's agents by role, to seal a value for
@Data()
export class RuntimeSecretProject {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({})
    pmId?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    engineerIds!: string[];
}

@Data()
export class RuntimeProjectSecretsResponse {
    @Field({ description: "The secrets it reads, with their values (the secretary: every project's)", isRequired: true, ...ElementDto(RuntimeProjectSecret), vectorProps: { elementDataType: DataType.OBJECT } })
    secrets!: RuntimeProjectSecret[];

    @Field({ description: "The secretary's: every project, its agents by role", ...ElementDto(RuntimeSecretProject), vectorProps: { elementDataType: DataType.OBJECT } })
    projects?: RuntimeSecretProject[];
}

//-- the secretary sets one on the tenant owner's word: sealed on its computer for the tenant key and the readers
@Data()
export class RuntimeSetProjectSecretBody {
    @Field({ isRequired: true })
    projectId!: string;

    @Field({ isRequired: true, textLength: 64 })
    name!: string;

    @Field({ textLength: 200 })
    note?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    roles!: Role[];

    @Field({ description: "ProjectSecretContent sealed under contentContext.projectSecret(tenant, project, name)", isRequired: true, ...ElementDto(Envelope) })
    value!: Envelope;
}

@Data()
export class RuntimeRemoveProjectSecretBody {
    @Field({ isRequired: true })
    projectId!: string;

    @Field({ isRequired: true, textLength: 64 })
    name!: string;
}

@Data()
export class ProjectSecretParam {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    secretId!: string;
}
