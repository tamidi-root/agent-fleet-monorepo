import { AbstractModel, Column, DataType, Enum, Index, Model } from "@clairejs/core";

import { Role } from "../roles";

export enum SkillKind {
    CORE = "CORE", //-- versioned, never removed
    CATALOG = "CATALOG",
}

export enum SkillVersionStatus {
    DRAFT = "DRAFT",
    CURRENT = "CURRENT",
    DEPRECATED = "DEPRECATED",
}

//-- A skill in the platform catalog (design notes §5). Name and description apply to every version;
//-- instructions change only through a new version.
@Model()
@Index([["skillId", 1]], { unique: true })
export class Skill extends AbstractModel {
    @Column({ description: "Skill id, e.g. backend", isRequired: true, textLength: 64 })
    skillId!: string;

    @Column({ description: "Display name", isRequired: true, textLength: 128 })
    displayName!: string;

    @Column({ description: "What the skill covers", textLength: 1024 })
    description?: string;

    @Column({ isRequired: true, ...Enum(SkillKind) })
    kind!: SkillKind;

    @Column({ description: "Tools the skill depends on", vectorProps: { elementDataType: DataType.STRING } })
    needs?: string[];

    @Column({ description: "Current published version" })
    currentVersion?: number;

    @Column({ description: "Removed from the catalog" })
    removed?: boolean;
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

    @Column({ description: "SKILL.md", textLength: 65536 })
    instructions?: string;

    @Column({ description: "Shown to agents when they first load this version", textLength: 512 })
    changeNote?: string;

    @Column({ description: "Version this one started from" })
    basedOnVersion?: number;

    @Column({ isTimestamp: true })
    publishedAt?: number;
}

//-- Default skills per role. Required skills come with the role in code (REQUIRED_SKILLS).
@Model()
@Index([["role", 1]], { unique: true })
export class RoleDefault extends AbstractModel {
    @Column({ isRequired: true, ...Enum(Role) })
    role!: Role;

    @Column({ vectorProps: { elementDataType: DataType.STRING } })
    skillIds?: string[];
}
