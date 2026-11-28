import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { ActivityStatus, AttentionKind } from "../models/activity";
import { Role } from "../roles";

//-- Activities → Need attention

@Data()
export class AttentionItem {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true, ...Enum(AttentionKind) })
    kind!: AttentionKind;

    @Field({ isRequired: true })
    title!: string;

    @Field({})
    body?: string;

    @Field({ description: "Unset = the system" })
    agentId?: string;

    @Field({})
    agentName?: string;

    @Field({ ...Enum(Role) })
    agentRole?: Role;

    @Field({})
    projectId?: string;

    @Field({})
    projectName?: string;

    @Field({ description: "The owner's last comment" })
    reply?: string;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class AttentionList {
    @Field({ isRequired: true, ...ElementDto(AttentionItem), vectorProps: { elementDataType: DataType.OBJECT } })
    items!: AttentionItem[];
}

export enum AttentionAction {
    APPROVE = "APPROVE",
    REJECT = "REJECT",
    ANSWER = "ANSWER", //-- a question: the reply answers it
    COMMENT = "COMMENT", //-- an approval: ask back, it stays open
    DISMISS = "DISMISS",
}

@Data()
export class AttentionActionBody {
    @Field({ isRequired: true, ...Enum(AttentionAction) })
    action!: AttentionAction;

    @Field({ textLength: 2048 })
    reply?: string;
}

//-- Activities → All activities

export enum ActivityFilter {
    ALL = "ALL",
    RUNNING = "RUNNING",
    DONE = "DONE",
}

@Data()
export class ActivityFeedQuery {
    @Field({ ...Enum(ActivityFilter) })
    status?: ActivityFilter;

    @Field({})
    agentId?: string;

    @Field({})
    projectId?: string;
}

@Data()
export class ActivityFeedItem {
    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "Unset = the owner or the system" })
    agentId?: string;

    @Field({ description: "Agent name, else the owner's email" })
    actor?: string;

    @Field({ isRequired: true })
    verb!: string;

    @Field({})
    object?: string;

    @Field({})
    projectName?: string;

    @Field({ isRequired: true, ...Enum(ActivityStatus) })
    status!: ActivityStatus;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class ActivityFilterOption {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;
}

@Data()
export class ActivityFeed {
    @Field({ description: "Latest first, at most 200", isRequired: true, ...ElementDto(ActivityFeedItem), vectorProps: { elementDataType: DataType.OBJECT } })
    items!: ActivityFeedItem[];

    @Field({ isRequired: true, ...ElementDto(ActivityFilterOption), vectorProps: { elementDataType: DataType.OBJECT } })
    agents!: ActivityFilterOption[];

    @Field({ isRequired: true, ...ElementDto(ActivityFilterOption), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: ActivityFilterOption[];
}
