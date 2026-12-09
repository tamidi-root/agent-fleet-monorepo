import { AbstractModel, Column, DataType, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import type { AgentJobGiver } from "../dtos/agent-job";
import { Agent } from "./agent";
import { Tenant } from "./tenant";

//-- Recurring work someone gave an agent (docs/agent-jobs-plan.md). The platform only keeps it, durably, so a moved or
//-- replaced computer fetches it again; the agent's computer runs the schedule. When and for whom stay in the clear;
//-- what to do is sealed for the agent.
@Model()
@Index([
    ["agentId", 1],
    ["createdAt", 1],
])
export class AgentJob extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;

    @Column({ description: "Five cron fields: minute hour day month weekday", isRequired: true, textLength: 128 })
    cron!: string;

    @Column({ description: "The IANA time zone the schedule is read in", isRequired: true, textLength: 64 })
    timezone!: string;

    @Column({ description: "Who set it: they get each run's result", isRequired: true, dataType: DataType.OBJECT })
    giver!: AgentJobGiver;

    @Column({ description: "What to do, sealed for the agent", isRequired: true, dataType: DataType.OBJECT })
    content!: Envelope;

    @Column({ isRequired: true })
    enabled!: boolean;

    @Column({ description: "Runs once, then turns itself off (a reminder)" })
    once?: boolean;

    @Column({ description: "The task of this agent it serves (a check job): removed when that task is done, failed or reopened" })
    taskId?: string;

    @Column({ description: "Turned off from then on (a check job: 24 hours after it was set)", isTimestamp: true })
    expiresAt?: number;

    @Column({ description: "The last slot run: moved forward only, so one slot runs once", isTimestamp: true })
    lastRunAt?: number;

    @Column({ description: "What a run leaves for the next one (where it stopped reading mail), sealed for the agent", dataType: DataType.OBJECT })
    state?: Envelope;
}
