//-- The plaintext inside task envelopes (design/task-loop-plan.md §1.2, §5). The platform never sees these; the writer
//-- checks the shape before sealing and the reader checks it after opening (the runtime has the same checks in Python).

export const TASK_SUMMARY_MAX = 300;
export const TASK_OUTCOME_MAX = 12;
export const TASK_CRITERION_MAX = 400;
export const TASK_CONTEXT_MAX = 4000;

//-- a task's description: what to do, and outcomes someone else can check
export interface TaskContent {
    summary: string;
    outcome: string[];
    context?: string;
}

//-- the receiver's hand-in: evidence for every criterion, and what it delivers
export interface HandInContent {
    evidence: { criterion: number; evidence: string }[];
    deliverables?: { name: string; content: string }[];
    effort?: string;
    deviations?: string;
    risks?: string;
}

export type CriterionMet = "yes" | "partly" | "no";
export type QualityRating = "good" | "ok" | "weak";

//-- the giver's review record
export interface ReviewContent {
    criteria: { criterion: number; met: CriterionMet; note?: string }[];
    quality?: Record<string, { rating: QualityRating; note?: string }>;
    schedule?: { slipDays?: number; cause?: string };
    feedback: string;
    agreed?: string;
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

//-- the description's shape, or the reason it isn't one (vague wording is the reader's model to judge)
export const checkTaskContent = (value: unknown): { content: TaskContent } | { error: string } => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "not an object" };
    const record = Object.fromEntries(Object.entries(value));
    const summary = text(record.summary, TASK_SUMMARY_MAX);
    if (!summary) return { error: "summary is missing" };
    const outcome = (Array.isArray(record.outcome) ? record.outcome : []).map((item) => text(item, TASK_CRITERION_MAX)).filter(Boolean);
    if (!outcome.length) return { error: "at least one expected outcome is needed" };
    if (outcome.length > TASK_OUTCOME_MAX) return { error: `at most ${TASK_OUTCOME_MAX} outcomes` };
    const context = text(record.context, TASK_CONTEXT_MAX);
    return { content: { summary, outcome, ...(context && { context }) } };
};

export const CRITERION_MET: CriterionMet[] = ["yes", "partly", "no"];

const record = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined);
const list = (value: unknown) => (Array.isArray(value) ? value.map(record).filter((item): item is Record<string, unknown> => !!item) : []);
const isMet = (value: unknown): value is CriterionMet => value === "yes" || value === "partly" || value === "no";

//-- a hand-in as written by a receiver's runtime, or undefined when it isn't one
export const readHandIn = (value: unknown): HandInContent | undefined => {
    const body = record(value);
    if (!body || !Array.isArray(body.evidence)) return undefined;
    const optional = (key: string) => (typeof body[key] === "string" && body[key] ? { [key]: text(body[key], 2000) } : {});
    return {
        evidence: list(body.evidence).map((item) => ({ criterion: Number(item.criterion) || 0, evidence: text(item.evidence, 4000) })),
        deliverables: list(body.deliverables).map((item) => ({ name: text(item.name, 200), content: typeof item.content === "string" ? item.content : "" })),
        ...optional("effort"),
        ...optional("deviations"),
        ...optional("risks"),
    };
};

//-- a review record, or undefined when it isn't one
export const readReview = (value: unknown): ReviewContent | undefined => {
    const body = record(value);
    if (!body || !Array.isArray(body.criteria) || typeof body.feedback !== "string") return undefined;
    return {
        criteria: list(body.criteria).flatMap((item) => (isMet(item.met) ? [{ criterion: Number(item.criterion) || 0, met: item.met, ...(typeof item.note === "string" && item.note && { note: text(item.note, 600) }) }] : [])),
        feedback: text(body.feedback, 4000),
        ...(typeof body.agreed === "string" && body.agreed && { agreed: text(body.agreed, 600) }),
    };
};
