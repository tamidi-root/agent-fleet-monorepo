import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { InboxItemKind } from "../models/inbox-lease";
import { ProjectDetail } from "./project";
import { TaskKind, TaskStatus } from "../models/task";

//-- The agent-facing loop API (design/agent-runtime-plan.md §9, §11): inbox with leases, the relay, tasks, the agent
//-- config. Every call is one agent's session (issued to fleet-host for an agent on its computer).

@Data()
export class RuntimeTask {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    ref!: string;

    @Field({ isRequired: true, ...Enum(TaskKind) })
    kind!: TaskKind;

    @Field({ isRequired: true, ...Enum(TaskStatus) })
    status!: TaskStatus;

    @Field({})
    projectId?: string;

    @Field({})
    ownerAgentId?: string;

    @Field({})
    ownerUserId?: string;

    @Field({})
    createdByAgentId?: string;

    @Field({})
    createdByUserId?: string;

    @Field({})
    parentId?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    waitingOn!: string[];

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ ...ElementDto(Envelope) })
    progress?: Envelope;

    @Field({ ...ElementDto(Envelope) })
    outputs?: Envelope;

    @Field({})
    reason?: string;

    @Field({ isRequired: true })
    attempts!: number;

    @Field({ isTimestamp: true })
    deadline?: number;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class RuntimeMessage {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    threadKey!: string;

    @Field({})
    fromAgentId?: string;

    @Field({})
    fromUserId?: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    toAgentIds!: string[];

    @Field({ vectorProps: { elementDataType: DataType.STRING } })
    toUserIds?: string[];

    @Field({})
    projectId?: string;

    @Field({})
    taskId?: string;

    @Field({ isRequired: true })
    dedupeKey!: string;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    envelope!: Envelope;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class InboxReceiveBody {
    @Field({ description: "Items to take, 1–10", rangeProps: { min: 1, max: 10 } })
    max?: number;

    @Field({ description: "Long poll, 0–20 seconds", rangeProps: { min: 0, max: 20 } })
    waitSeconds?: number;

    @Field({ description: "Lease length, 10–900 seconds", rangeProps: { min: 10, max: 900 } })
    leaseSeconds?: number;
}

@Data()
export class InboxItem {
    @Field({ description: "Extend or acknowledge with it; refused once the lease ended or was replaced", isRequired: true })
    leaseToken!: string;

    @Field({ isRequired: true, isTimestamp: true })
    leaseUntil!: number;

    @Field({ isRequired: true, ...Enum(InboxItemKind) })
    kind!: InboxItemKind;

    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "How many times it was handed out (a crash or an expired lease brings it back)", isRequired: true })
    receiveCount!: number;

    @Field({ ...ElementDto(RuntimeTask) })
    task?: RuntimeTask;

    @Field({ ...ElementDto(RuntimeMessage) })
    message?: RuntimeMessage;
}

@Data()
export class InboxReceiveResponse {
    @Field({ isRequired: true, ...ElementDto(InboxItem), vectorProps: { elementDataType: DataType.OBJECT } })
    items!: InboxItem[];
}

@Data()
export class InboxLeaseBody {
    @Field({ isRequired: true, textLength: 64 })
    leaseToken!: string;

    @Field({ rangeProps: { min: 10, max: 900 } })
    leaseSeconds?: number;
}

@Data()
export class InboxLeaseResponse {
    @Field({ isRequired: true, isTimestamp: true })
    leaseUntil!: number;
}

@Data()
export class SendMessageBody {
    @Field({ isRequired: true, textLength: 128 })
    threadKey!: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING, minLength: 0, maxLength: 50 } })
    toAgentIds!: string[];

    @Field({ description: "Also for the company owner (the console's chat with this agent: threadKey chatThread(agentId))" })
    toOwner?: boolean;

    @Field({})
    projectId?: string;

    @Field({})
    taskId?: string;

    @Field({ description: "The outbox key: a repeat with the same key is the same message", isRequired: true, textLength: 128 })
    dedupeKey!: string;

    @Field({ description: "Sealed to the recipients and the tenant key; context contentContext.relay(…)", isRequired: true, ...ElementDto(Envelope) })
    envelope!: Envelope;
}

@Data()
export class SendMessageResponse {
    @Field({ isRequired: true })
    id!: string;
}

//-- the asker's task, released and set waiting on the new one, in the same step
@Data()
export class TaskBlocks {
    @Field({ isRequired: true })
    taskId!: string;

    @Field({ isRequired: true, textLength: 64 })
    leaseToken!: string;
}

@Data()
export class CreateTaskBody {
    @Field({ description: "Random id; the content's context is contentContext.task(tenant, ref)", isRequired: true, textLength: 32 })
    ref!: string;

    @Field({ isRequired: true, ...Enum(TaskKind) })
    kind!: TaskKind;

    @Field({})
    ownerAgentId?: string;

    @Field({})
    ownerUserId?: string;

    @Field({})
    projectId?: string;

    @Field({})
    parentId?: string;

    @Field({ isTimestamp: true })
    deadline?: number;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ ...ElementDto(TaskBlocks) })
    blocks?: TaskBlocks;
}

@Data()
export class UpdateTaskBody {
    @Field({ description: "The owner's lease (from the inbox); unset for the creator accepting or reopening", textLength: 64 })
    leaseToken?: string;

    @Field({ ...Enum(TaskStatus) })
    status?: TaskStatus;

    @Field({ ...ElementDto(Envelope) })
    progress?: Envelope;

    @Field({ ...ElementDto(Envelope) })
    outputs?: Envelope;

    @Field({ textLength: 64 })
    reason?: string;
}

@Data()
export class RuntimeSkill {
    @Field({ isRequired: true })
    skillId!: string;

    @Field({ isRequired: true })
    version!: number;

    @Field({ isRequired: true })
    required!: boolean;
}

@Data()
export class RuntimeProvider {
    @Field({ isRequired: true })
    type!: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    models!: string[];

    @Field({})
    baseUrl?: string;

    @Field({ description: "The key is a secret card for this agent (opened through fleet-host's key socket)", isRequired: true })
    hasKey!: boolean;
}

@Data()
export class RuntimeProjectRef {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ description: "Changes when the project, its knowledge or channels change", isRequired: true })
    version!: number;
}

//-- One versioned document: the runtime refetches it when told it changed, or every few minutes (If-None-Match).
@Data()
export class RuntimeConfig {
    @Field({ isRequired: true })
    version!: string;

    @Field({ isRequired: true })
    agentId!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true })
    role!: string;

    @Field({})
    personality?: string;

    @Field({ isRequired: true })
    email!: string;

    @Field({ isRequired: true })
    tenantId!: string;

    @Field({ description: "The company key's fingerprint (the pinned one is checked by fleet-host)" })
    tenantKeyFingerprint?: string;

    @Field({})
    budgetCents?: number;

    @Field({ isRequired: true })
    spendCents!: number;

    @Field({ isRequired: true, ...ElementDto(RuntimeSkill), vectorProps: { elementDataType: DataType.OBJECT } })
    skills!: RuntimeSkill[];

    @Field({ isRequired: true, ...ElementDto(RuntimeProvider), vectorProps: { elementDataType: DataType.OBJECT } })
    providers!: RuntimeProvider[];

    @Field({ isRequired: true, ...ElementDto(RuntimeProjectRef), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: RuntimeProjectRef[];
}

@Data()
export class RuntimeStatusBody {
    @Field({ isRequired: true, textLength: 32 })
    runtimeVersion!: string;

    @Field({})
    currentTaskId?: string;

    @Field({ description: "Model spend since the last report, cents" })
    spendCents?: number;
}

@Data()
export class RuntimeOkResponse {
    @Field({ isRequired: true })
    ok!: boolean;
}

@Data()
export class RuntimeProjectsResponse {
    @Field({ description: "The agent's projects; goal, knowledge and channels are envelopes widened to it", isRequired: true, ...ElementDto(ProjectDetail), vectorProps: { elementDataType: DataType.OBJECT } })
    projects!: ProjectDetail[];
}

@Data()
export class RuntimeProviderCard {
    @Field({ isRequired: true })
    type!: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    models!: string[];

    @Field({})
    baseUrl?: string;

    @Field({ description: "The key's secret card (AiKeyCard), context contentContext.aiProvider(tenant, type)", ...ElementDto(Envelope) })
    secret?: Envelope;
}

@Data()
export class RuntimeProvidersResponse {
    @Field({ isRequired: true, ...ElementDto(RuntimeProviderCard), vectorProps: { elementDataType: DataType.OBJECT } })
    providers!: RuntimeProviderCard[];
}

//-- a pinned skill's text, as SKILL.md parts (design/agent-runtime-plan.md §5)
@Data()
export class RuntimeSkillDoc {
    @Field({ isRequired: true })
    skillId!: string;

    @Field({ isRequired: true })
    version!: number;

    @Field({ isRequired: true })
    name!: string;

    @Field({})
    description?: string;

    @Field({ isRequired: true })
    required!: boolean;

    @Field({})
    instructions?: string;
}

@Data()
export class RuntimeSkillsResponse {
    @Field({ isRequired: true, ...ElementDto(RuntimeSkillDoc), vectorProps: { elementDataType: DataType.OBJECT } })
    skills!: RuntimeSkillDoc[];
}
