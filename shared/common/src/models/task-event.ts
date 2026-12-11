import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import { Task } from "./task";

//-- What happens to a task after it is given (design/task-loop-plan.md §5, §9): the receiver hands it in with evidence,
//-- the giver reviews it, the receiver re-estimates or the two revise its description. The platform keeps who, when,
//-- the verdict and the estimate in the clear; the content is an envelope (context contentContext.taskEvent).
export enum TaskEventType {
    HANDED_IN = "HANDED_IN",
    REVIEWED = "REVIEWED",
    RE_ESTIMATED = "RE_ESTIMATED",
    REVISED = "REVISED",
    //-- the tenant owner closed it by hand in the console (Mark as)
    MARKED_DONE = "MARKED_DONE",
    MARKED_CANCELLED = "MARKED_CANCELLED",
    //-- the receiver gave up on it: what went wrong, sealed (readFailure)
    FAILED = "FAILED",
    //-- the tenant owner gave it another attempt (after a failure, or at the spending cap)
    RETRIED = "RETRIED",
}

export enum ReviewVerdict {
    ACCEPT = "ACCEPT",
    REOPEN = "REOPEN",
    ACCEPT_WITH_FOLLOWUPS = "ACCEPT_WITH_FOLLOWUPS",
}

@Model()
@Index([["taskId", 1], ["createdAt", 1]])
@Index([["ref", 1]], { unique: true })
export class TaskEvent extends AbstractModel {
    @Column({ isRequired: true })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Task }) })
    taskId!: string;

    @Column({ description: "Random id chosen by the writer; the envelope's context is bound to it", isRequired: true, textLength: 32 })
    ref!: string;

    @Column({ isRequired: true, ...Enum(TaskEventType) })
    type!: TaskEventType;

    @Column({})
    byAgentId?: string;

    @Column({ description: "user id" })
    byUserId?: string;

    @Column({ ...Enum(ReviewVerdict) })
    verdict?: ReviewVerdict;

    @Column({ isTimestamp: true })
    estimate?: number;

    @Column({ dataType: DataType.OBJECT })
    envelope?: Envelope;
}
