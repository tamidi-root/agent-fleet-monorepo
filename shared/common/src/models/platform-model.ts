import { AbstractModel, Column, Enum, Index, Model } from "@clairejs/core";

export enum PlatformModelKind {
    CHAT = "CHAT",
    EMBEDDING = "EMBEDDING",
}

//-- The Platform tokens catalog: the models a company may allow for its agents. Each is served by the platform's
//-- LiteLLM under the same name (checked when the admin adds it).
@Model()
@Index([["model", 1]], { unique: true })
export class PlatformModel extends AbstractModel {
    @Column({ isRequired: true, textLength: 128 })
    model!: string;

    @Column({ isRequired: true, ...Enum(PlatformModelKind) })
    kind!: PlatformModelKind;
}

//-- A change of the Platform tokens markup by the platform admin.
@Model()
@Index([["createdAt", -1]])
export class MarkupChange extends AbstractModel {
    @Column({ isRequired: true, textLength: 256 })
    adminEmail!: string;

    @Column({ description: "ANTHROPIC, OPENAI or GEMINI; unset: the default markup", textLength: 16 })
    provider?: string;

    @Column({ description: "Unset: none (the default applied)", floating: true })
    beforePct?: number;

    @Column({ description: "Unset: none (the default applies)", floating: true })
    afterPct?: number;
}
