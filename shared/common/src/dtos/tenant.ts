import { Data, DataType, ElementDto, Field } from "@clairejs/core";

@Data()
export class CreateTenantBody {
    @Field({ isRequired: true, textLength: 128 })
    name!: string;

    @Field({ description: "Terms of Service and Privacy Policy accepted", isRequired: true })
    acceptTerms!: boolean;
}

@Data()
export class UpdateTenantBody {
    @Field({ isRequired: true, textLength: 128 })
    name!: string;
}

@Data()
export class TenantSetup {
    @Field({ isRequired: true })
    email!: boolean;

    @Field({ isRequired: true })
    aiProviders!: boolean;

    @Field({ isRequired: true })
    memory!: boolean;
}

//-- What Focus Mode needs before it unlocks (design/focus-mode-plan.md §1): every item true
@Data()
export class FocusReadiness {
    @Field({ description: "A secretary is hired", isRequired: true })
    secretary!: boolean;

    @Field({ description: "A PM is hired", isRequired: true })
    projectManager!: boolean;

    @Field({ description: "An active project has a PM", isRequired: true })
    project!: boolean;

    @Field({ description: "The secretary, and the PM and engineers of such a project, have a computer and are set up on it", isRequired: true })
    equipped!: boolean;

    @Field({ isRequired: true })
    aiProviders!: boolean;

    @Field({ isRequired: true })
    memory!: boolean;

    @Field({ description: "All of the above", isRequired: true })
    ready!: boolean;
}

@Data()
export class ProjectAttentionCount {
    @Field({ isRequired: true })
    projectId!: string;

    @Field({ isRequired: true })
    count!: number;
}

@Data()
export class TenantOverview {
    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "The tenant key's fingerprint; unset until the owner sets it up at onboarding", textLength: 64 })
    keyFingerprint?: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true })
    ownerEmail!: string;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;

    @Field({ isRequired: true })
    agents!: number;

    @Field({ description: "Agents with a computer", isRequired: true })
    agentsReady!: number;

    @Field({ isRequired: true })
    working!: number;

    @Field({ isRequired: true })
    sleeping!: number;

    @Field({ isRequired: true })
    noComputer!: number;

    @Field({ isRequired: true })
    computers!: number;

    @Field({ description: "Distinct kinds of computers", isRequired: true })
    computerKinds!: number;

    @Field({ isRequired: true })
    projects!: number;

    @Field({ description: "Open items in Activities that need the owner", isRequired: true })
    attention!: number;

    @Field({ description: "Of those, the ones raised since the signed-in member last looked", isRequired: true })
    attentionUnread!: number;

    @Field({ description: "Spend this month, cents", isRequired: true })
    spendCents!: number;

    @Field({ description: "Company cap per month, cents", isRequired: true })
    capCents!: number;

    @Field({ description: "Platform tokens: mana left (bought − used); unset when the company hasn't added them" })
    manaLeft?: number;

    @Field({ description: "Platform tokens: mana bought in all (the bar's full width)" })
    manaBought?: number;

    @Field({ description: "Setup steps: email, AI providers, memory", isRequired: true, ...ElementDto(TenantSetup) })
    setup!: TenantSetup;

    @Field({ description: "What Focus Mode still needs", isRequired: true, ...ElementDto(FocusReadiness) })
    focus!: FocusReadiness;

    @Field({ description: "Open Need attention items per project (projects with none are left out)", isRequired: true, ...ElementDto(ProjectAttentionCount), vectorProps: { elementDataType: DataType.OBJECT } })
    attentionByProject!: ProjectAttentionCount[];

    @Field({ description: "Connectors whose sign-in was lost: the tenant owner signs in again", isRequired: true })
    connectorsNeedSignIn!: number;
}
