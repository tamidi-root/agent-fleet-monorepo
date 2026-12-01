import { Data, DataType, ElementDto, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";

//-- Knowledge & Skills → Skills: the company's own skills (design/agent-runtime-plan.md §5.4). Their SKILL.md is
//-- company content, sealed in the owner's browser per version; name and description are in the clear (pickers).

export const COMPANY_SKILL_NAME_MAX = 128;
export const COMPANY_SKILL_DESCRIPTION_MAX = 1024;
export const COMPANY_SKILL_INSTRUCTIONS_MAX = 60_000;
export const COMPANY_SKILL_CHANGE_NOTE_MAX = 512;
//-- a company skill's id: chosen in the browser (its versions are sealed under it), unique across companies
export const COMPANY_SKILL_ID = /^t-[a-z0-9-]{1,40}-[0-9a-f]{6}$/;

//-- the plaintext of a sealed version
export interface CompanySkillContent {
    instructions: string;
}

@Data()
export class CompanySkillInfo {
    @Field({ isRequired: true })
    skillId!: string;

    @Field({ isRequired: true })
    displayName!: string;

    @Field({})
    description?: string;

    @Field({ isRequired: true })
    currentVersion!: number;

    @Field({ description: "The current version's SKILL.md, sealed", isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ description: "What changed in the current version" })
    changeNote?: string;

    @Field({ description: "Agents that have it", isRequired: true })
    agents!: number;

    @Field({ description: "Of those, on an older version (auto-update off)", isRequired: true })
    agentsOnOlder!: number;

    @Field({ description: "Who changed it last" })
    updatedBy?: string;

    @Field({ isRequired: true, isTimestamp: true })
    updatedAt!: number;
}

@Data()
export class CompanySkillListResponse {
    @Field({ isRequired: true, ...ElementDto(CompanySkillInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    skills!: CompanySkillInfo[];
}

//-- create (version 1), or change: name and description in place; new instructions are a new version (`version`,
//-- the one `content` was sealed for: the current one + 1)
@Data()
export class SaveCompanySkillBody {
    @Field({ description: "A new skill's id (t-<slug>-<6 hex>), chosen in the browser before sealing its first version", textLength: 64 })
    skillId?: string;

    @Field({ isRequired: true, textLength: COMPANY_SKILL_NAME_MAX })
    displayName!: string;

    @Field({ textLength: COMPANY_SKILL_DESCRIPTION_MAX })
    description?: string;

    @Field({ description: "SKILL.md of the new version, sealed under contentContext.skill(…, version)", ...ElementDto(Envelope) })
    content?: Envelope;

    @Field({ description: "The version `content` was sealed for" })
    version?: number;

    @Field({ textLength: COMPANY_SKILL_CHANGE_NOTE_MAX })
    changeNote?: string;
}
