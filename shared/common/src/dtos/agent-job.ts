import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { GiverProvider } from "../task-giver";

//-- Who set an agent job (docs/agent-jobs-plan.md): a platform user (the tenant owner, a member), another agent of the
//-- company, or a person outside the platform by their account on Slack, Lark or email. One of the three.
@Data()
export class AgentJobGiver {
    @Field({ description: "A platform user who is a member of the company" })
    userId?: string;

    @Field({ description: "Another agent of the company" })
    agentId?: string;

    @Field({ ...Enum(GiverProvider) })
    provider?: GiverProvider;

    @Field({ description: "Their account on that provider", textLength: 256 })
    account?: string;

    @Field({ description: "Their proven email, when known", textLength: 256 })
    email?: string;
}

@Data()
export class RuntimeAgentJob {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    cron!: string;

    @Field({ isRequired: true })
    timezone!: string;

    @Field({ isRequired: true, ...ElementDto(AgentJobGiver) })
    giver!: AgentJobGiver;

    @Field({ description: "What to do, sealed for the agent", isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ isRequired: true })
    enabled!: boolean;

    @Field({ description: "Runs once, then turns itself off" })
    once?: boolean;

    @Field({ description: "The task of this agent it serves: removed when that task is done, failed or reopened" })
    taskId?: string;

    @Field({ description: "Turned off from then on (a check job: 24 hours after it was set)", isTimestamp: true })
    expiresAt?: number;

    @Field({ isTimestamp: true })
    lastRunAt?: number;

    @Field({ description: "What the last run left for the next one, sealed for the agent", ...ElementDto(Envelope) })
    state?: Envelope;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class RuntimeAgentJobsResponse {
    @Field({ description: "Changes whenever the agent's jobs change (not on a run)", isRequired: true })
    version!: number;

    @Field({ isRequired: true, ...ElementDto(RuntimeAgentJob), vectorProps: { elementDataType: DataType.OBJECT } })
    jobs!: RuntimeAgentJob[];
}

@Data()
export class CreateAgentJobBody {
    @Field({ isRequired: true, textLength: 128 })
    cron!: string;

    @Field({ isRequired: true, textLength: 64 })
    timezone!: string;

    @Field({ isRequired: true, ...ElementDto(AgentJobGiver) })
    giver!: AgentJobGiver;

    @Field({ isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;

    @Field({ description: "Runs once, at the schedule's next slot, then turns itself off" })
    once?: boolean;

    @Field({ description: "A check job for a task of this agent: removed with that task's end, and off 24 hours after it was set" })
    taskId?: string;
}

@Data()
export class UpdateAgentJobBody {
    @Field({ textLength: 128 })
    cron?: string;

    @Field({ textLength: 64 })
    timezone?: string;

    @Field({})
    enabled?: boolean;

    @Field({ ...ElementDto(Envelope) })
    content?: Envelope;
}

//-- what a run leaves for the next one (docs/agent-mail-plan.md: where it stopped reading mail); saved after the run
//-- succeeded, without changing the jobs' version
@Data()
export class SaveAgentJobStateBody {
    @Field({ description: "Sealed for the agent", isRequired: true, ...ElementDto(Envelope) })
    state!: Envelope;
}

@Data()
export class RunAgentJobBody {
    @Field({ description: "The scheduled time being run", isRequired: true, isTimestamp: true })
    slot!: number;
}

@Data()
export class RunAgentJobResponse {
    @Field({ description: "False: this slot (or a later one) was already run, here or on another computer", isRequired: true })
    ran!: boolean;
}
