import { Data, DataType, ElementDto, Field } from "@clairejs/core";

@Data()
export class CheckDomainBody {
    @Field({ description: "Email domain, e.g. agents.yourcompany.com", isRequired: true, textLength: 253 })
    domain!: string;
}

@Data()
export class DomainCheckResult {
    @Field({ isRequired: true })
    domain!: string;

    @Field({ description: "The domain is well formed", isRequired: true })
    valid!: boolean;

    @Field({ description: "Already used by another company", isRequired: true })
    taken!: boolean;

    @Field({ description: "MX hosts, lowest preference first", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    mx!: string[];

    @Field({ description: "MX preference of the first host" })
    mxPriority?: number;

    @Field({ description: "IMAP host found by autodiscovery (host:port)" })
    imap?: string;

    @Field({ description: "An SPF record exists", isRequired: true })
    spf!: boolean;
}

@Data()
export class CreateTenantBody {
    @Field({ isRequired: true, textLength: 128 })
    name!: string;

    @Field({ isRequired: true, textLength: 253 })
    emailDomain!: string;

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

@Data()
export class TenantOverview {
    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "The tenant key's fingerprint; unset until the owner sets it up at onboarding", textLength: 64 })
    keyFingerprint?: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true })
    emailDomain!: string;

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
}
