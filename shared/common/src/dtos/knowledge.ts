import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { AgentKeyInfo } from "./agent-key";
import { KnowledgeKind } from "../models/project";

//-- Console → Knowledge: the company's knowledge and every project's, sealed (opened in the browser).
@Data()
export class KnowledgeEntry {
    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "Unset: company knowledge" })
    projectId?: string;

    @Field({})
    projectName?: string;

    @Field({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Field({ description: "Envelope of KnowledgeContent", isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ description: "Who added it (a person or an agent)" })
    addedBy?: string;

    @Field({ description: "Who changed it last (a person or an agent)" })
    updatedBy?: string;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;

    @Field({ isRequired: true, isTimestamp: true })
    updatedAt!: number;
}

@Data()
export class KnowledgeListResponse {
    @Field({ isRequired: true, ...ElementDto(KnowledgeEntry), vectorProps: { elementDataType: DataType.OBJECT } })
    company!: KnowledgeEntry[];

    @Field({ description: "Every project's, newest change first", isRequired: true, ...ElementDto(KnowledgeEntry), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: KnowledgeEntry[];

    @Field({ description: "The keys of the agents that wrote any of it (past ones too): their signatures are checked in the browser", isRequired: true, ...ElementDto(AgentKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    keys!: AgentKeyInfo[];
}

@Data()
export class SaveKnowledgeBody {
    @Field({ description: "Unset: company knowledge; changing it moves the item (sealed again for its new readers)" })
    projectId?: string;

    @Field({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Field({ description: "Envelope of KnowledgeContent, under the item's context (knowledgeContext)", isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;
}

//-- What an agent reads: the company's knowledge, and that of the projects it reads (members; the secretary all)
@Data()
export class RuntimeKnowledgeItem {
    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "Unset: company knowledge" })
    projectId?: string;

    @Field({ isRequired: true, ...Enum(KnowledgeKind) })
    kind!: KnowledgeKind;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({})
    addedBy?: string;

    @Field({ isRequired: true, isTimestamp: true })
    updatedAt!: number;
}

@Data()
export class RuntimeKnowledgeResponse {
    @Field({ isRequired: true, ...ElementDto(RuntimeKnowledgeItem), vectorProps: { elementDataType: DataType.OBJECT } })
    items!: RuntimeKnowledgeItem[];

    @Field({ description: "The agent may write company knowledge (the secretary)", isRequired: true })
    writesCompany!: boolean;

    @Field({ description: "Projects whose knowledge the agent may write", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    writesProjects!: string[];
}

@Data()
export class RuntimeKnowledgeSaved {
    @Field({ isRequired: true })
    id!: string;
}
