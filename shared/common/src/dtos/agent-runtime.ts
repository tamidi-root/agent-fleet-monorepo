import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { InboxItemKind } from "../models/inbox-lease";
import { ProjectDetail } from "./project";
import { TaskKind, TaskLevel, TaskStatus } from "../models/task";
import { ReviewVerdict, TaskEventType } from "../models/task-event";
import { AgentKeyInfo } from "./agent-key";
import { LarkThreadRef } from "../lark";
import { SlackThreadRef } from "../slack";
import { TelegramThreadRef } from "../telegram";
import { GoogleChatThreadRef } from "../google-chat";
import { OutsideGiver, TaskGiverBody } from "../task-giver";
import { BrowserSessionStatus } from "../models/browser-session";
import { AttentionState } from "../models/activity";

//-- The agent-facing loop API (design/agent-runtime-plan.md §9, §11): inbox with leases, the relay, tasks, the agent
//-- config. Every call is one agent's session (issued to fleet-host for an agent on its computer).

@Data()
export class RuntimeTask {
    @Field({ isRequired: true })
    id!: string;

    @Field({ description: "The project's features it is about", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    tags!: string[];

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

    @Field({ description: "Given in Slack: the thread to report back in", ...ElementDto(SlackThreadRef) })
    slackThread?: SlackThreadRef;

    @Field({ description: "Given in Lark: the thread to report back in", ...ElementDto(LarkThreadRef) })
    larkThread?: LarkThreadRef;

    @Field({ description: "Given in Telegram: the thread to report back in", ...ElementDto(TelegramThreadRef) })
    telegramThread?: TelegramThreadRef;

    @Field({ description: "Given in Google Chat: the thread to report back in", ...ElementDto(GoogleChatThreadRef) })
    googleChatThread?: GoogleChatThreadRef;

    @Field({ description: "Given by a person outside the platform: they review it in the thread, and this agent records their verdict", ...ElementDto(OutsideGiver) })
    giver?: OutsideGiver;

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

    @Field({ ...Enum(TaskLevel) })
    level?: TaskLevel;

    @Field({ isTimestamp: true })
    estimate?: number;

    @Field({ isRequired: true })
    reopens!: number;

    @Field({ isTimestamp: true })
    handedInAt?: number;

    @Field({})
    fromMessageId?: string;

    @Field({ isTimestamp: true })
    doneAt?: number;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

//-- a hand-in, review, re-estimate or revision (design/task-loop-plan.md §5)
@Data()
export class RuntimeTaskEvent {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    taskId!: string;

    @Field({ isRequired: true })
    ref!: string;

    @Field({ isRequired: true, ...Enum(TaskEventType) })
    type!: TaskEventType;

    @Field({})
    byAgentId?: string;

    @Field({})
    byUserId?: string;

    @Field({ ...Enum(ReviewVerdict) })
    verdict?: ReviewVerdict;

    @Field({ isTimestamp: true })
    estimate?: number;

    @Field({ description: "context contentContext.taskEvent(tenant, task ref, event ref)", ...ElementDto(Envelope) })
    envelope?: Envelope;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class TaskDetailResponse {
    @Field({ isRequired: true, ...ElementDto(RuntimeTask) })
    task!: RuntimeTask;

    @Field({ description: "Oldest first", isRequired: true, ...ElementDto(RuntimeTaskEvent), vectorProps: { elementDataType: DataType.OBJECT } })
    events!: RuntimeTaskEvent[];

    @Field({ description: "Tasks broken down from it", isRequired: true, ...ElementDto(RuntimeTask), vectorProps: { elementDataType: DataType.OBJECT } })
    children!: RuntimeTask[];
}

//-- the header a runtime sends with a platform tool call made for a project's work: the tool answers within it
export const WORK_PROJECT_HEADER = "x-fleet-project";

@Data()
export class TaskListResponse {
    @Field({ isRequired: true, ...ElementDto(RuntimeTask), vectorProps: { elementDataType: DataType.OBJECT } })
    tasks!: RuntimeTask[];
}

//-- the company's tasks, a page at a time, newest first
export const TASKS_PER_PAGE = 20;
//-- the project filter's value for the tasks on no project
export const NO_PROJECT = "none";

@Data()
export class TaskPageQuery {
    @Field({ description: `Only this project's tasks, or "${NO_PROJECT}" for those on no project` })
    projectId?: string;

    @Field({ description: "Only the tasks about this feature (one of the project's tags)", textLength: 64 })
    tag?: string;

    @Field({ description: "Only the tasks given at or after this time", isTimestamp: true })
    from?: number;

    @Field({ description: "Only the tasks given at or before this time", isTimestamp: true })
    to?: number;

    @Field({ description: "Leave out the cancelled tasks (the board)" })
    hideCancelled?: boolean;

    @Field({})
    page?: number;
}

@Data()
export class TaskPage {
    @Field({ isRequired: true, ...ElementDto(RuntimeTask), vectorProps: { elementDataType: DataType.OBJECT } })
    tasks!: RuntimeTask[];

    @Field({ isRequired: true })
    total!: number;

    @Field({ isRequired: true })
    page!: number;
}

//-- a sealed event the caller writes
@Data()
export class TaskEventBody {
    @Field({ description: "Random id, 16–32 base64url characters", isRequired: true, textLength: 32 })
    ref!: string;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    envelope!: Envelope;
}

@Data()
export class TaskReviewBody {
    @Field({ isRequired: true, textLength: 32 })
    ref!: string;

    @Field({ isRequired: true, ...Enum(ReviewVerdict) })
    verdict!: ReviewVerdict;

    @Field({ description: "The review record (criteria, quality, schedule, feedback), sealed for the receiver", isRequired: true, ...ElementDto(Envelope) })
    envelope!: Envelope;
}

//-- how busy an agent is right now: its open tasks (as the receiver) by state, and the dates it is held to
@Data()
export class RuntimeWorkload {
    @Field({ description: "Ready, not started", isRequired: true })
    ready!: number;

    @Field({ isRequired: true })
    inProgress!: number;

    @Field({ description: "Waiting on questions or the tasks it broke the work into", isRequired: true })
    waiting!: number;

    @Field({ description: "Handed in, being reviewed", isRequired: true })
    inReview!: number;

    @Field({ description: "The earliest deadline among its open tasks", isTimestamp: true })
    nextDeadline?: number;

    @Field({ description: "When it is free of the work it holds (ready, in progress, waiting): the latest of each task's estimate, or its deadline while not estimated. Unset: free now, or no task has a date", isTimestamp: true })
    freeAt?: number;

    @Field({ description: "When it was last given work", isTimestamp: true })
    lastGivenAt?: number;
}

//-- what the platform can tell about past work without reading it (reviews' content is the reviewer's, sealed)
@Data()
export class RuntimeTrackRecord {
    @Field({ description: "Work accepted in the last 90 days", isRequired: true })
    done!: number;

    @Field({ description: "Of those, accepted without a reopen", isRequired: true })
    firstTime!: number;

    @Field({ description: "Reopens across them", isRequired: true })
    reopens!: number;

    @Field({ description: "Done by their deadline (of those that had one)", isRequired: true })
    onTime!: number;

    @Field({ isRequired: true })
    late!: number;

    @Field({ description: "Failed in the last 90 days", isRequired: true })
    failed!: number;
}

@Data()
export class TaskFileUrlBody {
    @Field({ description: "tasks/<taskId>/<random>, in the task receiver's folder", isRequired: true, textLength: 80 })
    objectKey!: string;
}

@Data()
export class TaskFileUrl {
    @Field({ isRequired: true })
    url!: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

@Data()
export class RuntimeTeamMember {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true })
    role!: string;

    @Field({ isRequired: true })
    status!: string;

    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    projectIds!: string[];

    @Field({ description: "Projects it manages (PMs)", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    manages!: string[];

    @Field({ description: "Pinned skill ids", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    skills!: string[];

    @Field({ isRequired: true, ...ElementDto(RuntimeWorkload) })
    workload!: RuntimeWorkload;

    @Field({ isRequired: true, ...ElementDto(RuntimeTrackRecord) })
    record!: RuntimeTrackRecord;
}

//-- the company's agents and their endorsed keys: who to give work to, and whom to seal for (fleet-host checks the
//-- endorsements against the pinned company key, so the platform can't slip a key in)
@Data()
export class RuntimeTeamResponse {
    @Field({ isRequired: true })
    ownerId!: string;

    @Field({})
    ownerName?: string;

    @Field({ isRequired: true, ...ElementDto(RuntimeTeamMember), vectorProps: { elementDataType: DataType.OBJECT } })
    members!: RuntimeTeamMember[];

    @Field({ isRequired: true, ...ElementDto(AgentKeyInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    keys!: AgentKeyInfo[];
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

    @Field({ description: "A team chat message: the agents it @mentions", vectorProps: { elementDataType: DataType.STRING } })
    mentionAgentIds?: string[];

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

    @Field({ description: "On a project's team chat thread: the agents the message @mentions (each one is also a recipient)", vectorProps: { elementDataType: DataType.STRING } })
    mentionAgentIds?: string[];

    @Field({})
    taskId?: string;

    @Field({ description: "The outbox key: a repeat with the same key is the same message", isRequired: true, textLength: 128 })
    dedupeKey!: string;

    @Field({ description: "Sealed to the recipients and the tenant key; context contentContext.relay(…)", isRequired: true, ...ElementDto(Envelope) })
    envelope!: Envelope;

    @Field({
        description: "The stored files that go with it (chat/<random> in the sender's folder; the keys that open them are sealed): its recipients may read them",
        vectorProps: { elementDataType: DataType.STRING, minLength: 0, maxLength: 10 },
    })
    fileKeys?: string[];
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

    @Field({ description: "The project's features it is about: its PM (or the secretary) tags it; a new one joins the project's", vectorProps: { elementDataType: DataType.STRING, maxLength: 5 } })
    tags?: string[];

    @Field({ isTimestamp: true })
    deadline?: number;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ ...ElementDto(TaskBlocks) })
    blocks?: TaskBlocks;

    @Field({ description: "Record work given in a message to this agent: the owner's console message (the owner is the giver), or an internal relay message from another agent (that agent is the giver and reviews it)" })
    fromMessageId?: string;

    @Field({ description: "Record work a run of one of this agent's jobs takes on: the job's giver (a member of the company, or another agent) gives it and reviews it" })
    fromJobId?: string;

    @Field({ description: "Record work given in Slack (found by the machine's chat watch): the thread it reports back in", ...ElementDto(SlackThreadRef) })
    slackThread?: SlackThreadRef;

    @Field({ description: "Record work given in Lark (found by the machine's chat watch): the thread it reports back in", ...ElementDto(LarkThreadRef) })
    larkThread?: LarkThreadRef;

    @Field({ description: "Record work given in Telegram (its own bot got it): the thread it reports back in", ...ElementDto(TelegramThreadRef) })
    telegramThread?: TelegramThreadRef;

    @Field({ description: "Record work given in Google Chat (its own app got it): the thread it reports back in", ...ElementDto(GoogleChatThreadRef) })
    googleChatThread?: GoogleChatThreadRef;

    @Field({ description: "With a thread: who gave it. { userId }: a member of the company (the owner reviews in the console); { provider, account, email? }: a person outside the platform (they review in the thread, this agent records it). Unset: the owner", ...ElementDto(TaskGiverBody) })
    giver?: TaskGiverBody;
}

@Data()
export class TagTaskBody {
    @Field({ description: "The project's features it is about (replaces its tags); a new one joins the project's", isRequired: true, vectorProps: { elementDataType: DataType.STRING, maxLength: 5 } })
    tags!: string[];
}

//-- what a person adds to work they gave, in a later message: the description as it now is, and what was added (the event)
@Data()
export class AddToTaskBody {
    @Field({ description: "The task's description with the addition, sealed as on creation", isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ description: "What was added, sealed: recorded as a REVISED event", isRequired: true, ...ElementDto(TaskEventBody) })
    added!: TaskEventBody;
}

//-- where a task's giver said their verdict to the agent doing it: a console message (the platform checks it is theirs,
//-- to this agent), or a chat app whose sender the agent's runtime proved
@Data()
export class GiversWord {
    @Field({ description: "The console message that says it, or the secretary's message passing on the tenant owner's word", textLength: 64 })
    messageId?: string;

    @Field({ description: "Or the chat app it was said on (slack, lark, telegram, gchat)", textLength: 16 })
    provider?: string;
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

    @Field({ description: "With the lease: the receiver's expected finish (recorded as a re-estimate after the first)", isTimestamp: true })
    estimate?: number;

    @Field({ description: "With the lease: wait on these tasks (the ones it broke this task into); the lease is given back", vectorProps: { elementDataType: DataType.STRING, maxLength: 20 } })
    waitOn?: string[];

    @Field({ description: "With the lease and status REVIEW: the hand-in, evidence per criterion", ...ElementDto(TaskEventBody) })
    handIn?: TaskEventBody;

    @Field({ description: "With the lease: the description as revised with the giver", ...ElementDto(TaskEventBody) })
    revised?: TaskEventBody;

    @Field({ description: "With the lease and status FAILED: what went wrong (the last error, how many tries), sealed", ...ElementDto(TaskEventBody) })
    failure?: TaskEventBody;

    @Field({ description: "Without a lease, by the giver (or, for a giver outside the platform, the agent doing it, recording their verdict): the review that accepts or reopens a task in review", ...ElementDto(TaskReviewBody) })
    review?: TaskReviewBody;

    @Field({ description: "Without a lease, by the agent doing a task a person gave: where that person said it is accepted, reopened or done (their word, which the agent records)", ...ElementDto(GiversWord) })
    giversWord?: GiversWord;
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

    @Field({ description: "Order of use, 0 first: the next one only when this one is out of credit", isRequired: true })
    priority!: number;

    @Field({ description: "PLATFORM: the company's mana bought; a top-up changes the config, so the agent tries it again" })
    manaBought?: number;
}

@Data()
export class RuntimeProjectRef {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ description: "Changes when the project, its knowledge or channels change", isRequired: true })
    version!: number;

    @Field({ description: "Its features (the tags its tasks carry)", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    tags!: string[];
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

    @Field({ description: "The agent's avatar image" })
    avatarUrl?: string;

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

    @Field({ description: "Changes when the connectors offered to this agent change (added, paused, access, sealed details widened)", isRequired: true })
    connectorsVersion!: string;

    @Field({ description: "Changes when knowledge this agent reads changes (the company's, or a project's it reads)" })
    knowledgeVersion?: string;

    @Field({ description: "Changes when the agent's own chat channels change (added, credentials replaced, removed, readers widened): fetch them again (GET /agent-runtime/channels)" })
    channelsVersion?: string;

    @Field({ description: "Changes when the agent's jobs change: fetch them again (GET /agent-runtime/jobs)" })
    jobsVersion?: number;

    @Field({ description: "Changes when the agent's SSH key for git changes (made, replaced, added on a host, readers widened, removed): fetch it again (GET /agent-runtime/git-key). Unset: no key" })
    gitKeyVersion?: string;

    @Field({ description: "Changes when a project secret this agent reads changes (set, replaced, roles, readers widened, removed): fetch them again (GET /agent-runtime/project-secrets). Unset: none" })
    projectSecretsVersion?: string;

    @Field({ description: "The secretary's: changes when connector requests wait for it (sign-in, listing): fetch them (GET /agent-runtime/connector-requests). Unset: none waits" })
    connectorRequestsVersion?: string;
}

//-- millionths of a USD per part
@Data()
export class RuntimePartSpend {
    @Field({ rangeProps: { min: 0 } })
    chat?: number;

    @Field({ rangeProps: { min: 0 } })
    task?: number;

    @Field({ rangeProps: { min: 0 } })
    memory?: number;
}

@Data()
export class RuntimeStatusBody {
    @Field({ isRequired: true, textLength: 32 })
    runtimeVersion!: string;

    @Field({})
    currentTaskId?: string;

    @Field({ description: "Model spend since the last report, cents" })
    spendCents?: number;

    @Field({ description: "Spend on the company's own keys since the last report, by part (Platform tokens spend is read from LiteLLM)", ...ElementDto(RuntimePartSpend) })
    ownKeySpend?: RuntimePartSpend;
}

@Data()
export class RuntimeOkResponse {
    @Field({ isRequired: true })
    ok!: boolean;
}

//-- an agent asking the owner for help (a captcha, a code only a person gets): an item in Need attention whose details
//-- and answer stay in the agent's chat, sealed; the item itself says only who needs help
@Data()
export class RuntimeAttentionResponse {
    @Field({ isRequired: true })
    id!: string;
}

//-- system packages the agent's terminal can't install itself (it isn't root): the owner approves them in Need attention,
//-- then the runtime installs exactly these. Debian package names only.
export const INSTALL_PACKAGE = /^[a-z0-9][a-z0-9+.-]{1,63}$/;
export const INSTALL_MAX_PACKAGES = 10;

@Data()
export class RuntimeInstallBody {
    @Field({ isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    packages!: string[];
}

//-- an item the agent raised, as it stands now (the owner's reply: a question back on an approval, or why it was rejected)
@Data()
export class RuntimeAttentionStatus {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true, ...Enum(AttentionState) })
    state!: AttentionState;

    @Field({})
    reply?: string;
}

//-- a file the agent attaches to a message to the owner: encrypted on its computer, stored like the owner's chat files
@Data()
export class RuntimeChatFileBody {
    @Field({ isRequired: true })
    size!: number;
}

//-- the owner's messages on the agent's chat since a time: how a run waiting on the owner's answer reads it
@Data()
export class RuntimeChatRepliesBody {
    @Field({ isRequired: true, isTimestamp: true })
    after!: number;
}

//-- an internal thread's messages to this agent since a time: how a turn reads follow-ups whose queue pointer is held
//-- behind the one in flight (the pointers are still delivered and acked as usual)
@Data()
export class RuntimeRelaySinceBody {
    @Field({ isRequired: true, textLength: 128 })
    threadKey!: string;

    @Field({ isRequired: true, isTimestamp: true })
    after!: number;
}

@Data()
export class RuntimeChatRepliesResponse {
    //-- a list: without vectorProps the response is stripped to one (empty) object
    @Field({ description: "Oldest first", isRequired: true, ...ElementDto(RuntimeMessage), vectorProps: { elementDataType: DataType.OBJECT } })
    messages!: RuntimeMessage[];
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

    @Field({ description: "PLATFORM: this agent's own key on the platform LiteLLM (a platform key, not the company's)" })
    key?: string;

    @Field({ description: "Order of use, 0 first", isRequired: true })
    priority!: number;

    @Field({ description: "PLATFORM: the catalog's embedding models (the agent may embed memory with them)", vectorProps: { elementDataType: DataType.STRING } })
    embeddingModels?: string[];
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

    @Field({ description: "A company skill: its SKILL.md sealed for the agent ({ instructions }), opened through the key socket", ...ElementDto(Envelope) })
    content?: Envelope;
}

@Data()
export class RuntimeMe {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true })
    role!: string;

    @Field({})
    personality?: string;

    @Field({ description: "The agent's avatar image, a URL it can download" })
    avatarUrl?: string;
}

@Data()
export class RuntimeSkillsResponse {
    @Field({ isRequired: true, ...ElementDto(RuntimeSkillDoc), vectorProps: { elementDataType: DataType.OBJECT } })
    skills!: RuntimeSkillDoc[];
}

//-- an agent hands its browser over (browser-session.ts)
@Data()
export class BrowserSessionInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true, ...Enum(BrowserSessionStatus) })
    status!: BrowserSessionStatus;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;

    @Field({ description: "Who ended it: agent, owner, expired" })
    endedBy?: string;
}
