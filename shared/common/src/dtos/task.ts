import { Data, ElementDto, Enum, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { TaskStatus } from "../models/task";
import { TaskReviewBody } from "./agent-runtime";

//-- The owner's side of tasks in the console (design/task-loop-plan.md §9): give work to the secretary or a PM, and
//-- review what comes back. Content is sealed in the browser.

@Data()
export class GiveTaskBody {
    @Field({ description: "Random id; the content's context is contentContext.task(tenant, ref, \"content\")", isRequired: true, textLength: 32 })
    ref!: string;

    @Field({ description: "The secretary or a PM", isRequired: true })
    ownerAgentId!: string;

    @Field({ isTimestamp: true })
    deadline?: number;

    @Field({ description: "The project it is for: one the PM runs (none: not about a project)" })
    projectId?: string;

    @Field({ description: "TaskContent sealed for the company key, the receiver (and the secretary when shared)", isRequired: true, ...ElementDto(Envelope) })
    content!: Envelope;
}

@Data()
export class ReviewTaskBody {
    @Field({ isRequired: true, ...ElementDto(TaskReviewBody) })
    review!: TaskReviewBody;
}

//-- what the tenant owner may mark a task in review, blocked or failed as
export const MARKABLE_STATUSES = [TaskStatus.DONE, TaskStatus.CANCELLED];

@Data()
export class MarkTaskBody {
    @Field({ description: "DONE or CANCELLED (cancelling also cancels its open subtasks)", isRequired: true, ...Enum(TaskStatus) })
    status!: TaskStatus;
}
