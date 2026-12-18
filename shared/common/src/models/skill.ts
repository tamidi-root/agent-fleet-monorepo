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

//-- A role's platform skills, set by platform admins: every agent of the role has all of them, and only them (the
//-- tenant owner adds company skills only). Saving the list adds and removes skills on every agent of the role.
@Model()
@Index([["role", 1]], { unique: true })
export class RoleDefault extends AbstractModel {
    @Column({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Column({ description: "The role's platform skills: every agent of the role has them", vectorProps: { elementDataType: DataType.STRING } })
    requiredSkillIds?: string[];
}
