import { AbstractModel, Column, DataType, Enum, Index, Model } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { Role } from "../roles";

//-- The current version is not a status: it is the newest published one (Skill.currentVersion).
//-- Publishing never deprecates older versions; deprecating is a deliberate admin action.
export enum SkillVersionStatus {
    DRAFT = "DRAFT",
    PUBLISHED = "PUBLISHED",
    DEPRECATED = "DEPRECATED",
}

//-- A skill: the platform's catalog (design notes §5), or a company's own (tenantId set; agent-runtime-plan §5.4), which
//-- only that company sees and assigns. Name and description apply to every version; instructions change only through
//-- a new version.
@Model()
@Index([["skillId", 1]], { unique: true })
export class Skill extends AbstractModel {
    @Column({ description: "Skill id, e.g. backend", isRequired: true, textLength: 64 })
    skillId!: string;

    @Column({ description: "Display name", isRequired: true, textLength: 128 })
    displayName!: string;

    @Column({ description: "What the skill covers", textLength: 1024 })
    description?: string;

    @Column({ description: "Current published version" })
    currentVersion?: number;

    @Column({ description: "Removed from the catalog" })
    removed?: boolean;

    @Column({ description: "The company that owns it; unset: a platform skill" })
    tenantId?: string;

    @Column({ description: "A company skill: who changed it last (a user id)" })
    updatedBy?: string;
}

//-- Published versions are immutable; changes go into a new version.
@Model()
@Index(
    [
        ["skillId", 1],
        ["version", 1],
    ],
    { unique: true },
)
export class SkillVersion extends AbstractModel {
    @Column({ isRequired: true, textLength: 64 })
    skillId!: string;

    @Column({ isRequired: true })
    version!: number;

    @Column({ isRequired: true, ...Enum(SkillVersionStatus) })
    status!: SkillVersionStatus;

    @Column({ description: "SKILL.md (a platform skill)", textLength: 65536 })
    instructions?: string;

    @Column({ description: "A company skill's SKILL.md, sealed in the owner's browser ({ instructions }; context skill)", dataType: DataType.OBJECT })
    content?: Envelope;

    @Column({ description: "Shown to agents when they first load this version", textLength: 512 })
    changeNote?: string;

    @Column({ description: "Version this one started from" })
    basedOnVersion?: number;

    @Column({ isTimestamp: true })
    publishedAt?: number;
}

//-- a named set of a role's optional skills: picking it ticks them all (design/skill-packs-plan.md)
export interface SkillPack {
    id: string;
    name: string;
    description?: string;
    skillIds: string[];
}

//-- Skills per role, set by platform admins: required skills come with every hire and can't be removed from the
//-- agent; optional skills are what the tenant owner may add, alone or through the role's packs. A skill is in at
//-- most one of the two lists; a pack's skills are optional ones.
@Model()
@Index([["role", 1]], { unique: true })
export class RoleDefault extends AbstractModel {
    @Column({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Column({ description: "Required skills", vectorProps: { elementDataType: DataType.STRING } })
    requiredSkillIds?: string[];

    @Column({ description: "Optional skills the tenant owner may add", vectorProps: { elementDataType: DataType.STRING } })
    optionalSkillIds?: string[];

    @Column({ description: "Packs of optional skills ({ id, name, description, skillIds })", vectorProps: { elementDataType: DataType.OBJECT } })
    packs?: SkillPack[];
}
