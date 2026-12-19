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

//-- a file a hand-in points to: encrypted with its own key, in the task receiver's space
export interface TaskFileRef {
    name: string;
    type: string;
    size: number;
    objectKey: string;
    key: string;
    nonce: string;
}

//-- one piece of evidence and its proof: a tool call the runtime recorded (any tool: the terminal, the file editor, a
//-- company tool's MCP server; with its real input and output), a screenshot, a file
export interface EvidenceItem {
    criterion: number;
    evidence: string;
    call?: { tool: string; input: string; output: string; failed?: boolean };
    screenshot?: TaskFileRef;
    file?: string;
}

//-- the receiver's hand-in: evidence for every criterion, and what it delivers
export interface HandInContent {
    evidence: EvidenceItem[];
    deliverables?: { name: string; content: string }[];
    //-- a parent's hand-in carries its parts' evidence (each part's files are read through that part's task)
    sources?: { taskId: string; by: string; summary: string; evidence: EvidenceItem[] }[];
    deployedUrl?: string;
    effort?: string;
    deviations?: string;
    risks?: string;
}

//-- blocked: the receiver can't meet it, it needs someone else's tool, access or word (the note names who)
export type CriterionMet = "yes" | "partly" | "no" | "blocked";
export type QualityRating = "good" | "ok" | "weak";

//-- the giver's review record
export interface ReviewContent {
    criteria: { criterion: number; met: CriterionMet; note?: string }[];
    smokeTested?: string;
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

export const CRITERION_MET: CriterionMet[] = ["yes", "partly", "no", "blocked"];

const record = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined);
const list = (value: unknown) => (Array.isArray(value) ? value.map(record).filter((item): item is Record<string, unknown> => !!item) : []);
const isMet = (value: unknown): value is CriterionMet => CRITERION_MET.some((met) => met === value);

const readFile = (value: unknown): TaskFileRef | undefined => {
    const file = record(value);
    if (!file || typeof file.objectKey !== "string" || typeof file.key !== "string" || typeof file.nonce !== "string") return undefined;
    return { name: text(file.name, 200), type: text(file.type, 64), size: Number(file.size) || 0, objectKey: file.objectKey, key: file.key, nonce: file.nonce };
};

const readEvidence = (value: unknown): EvidenceItem[] =>
    list(value).map((item) => {
        const call = record(item.call);
        const screenshot = readFile(item.screenshot);
        return {
            criterion: Number(item.criterion) || 0,
            evidence: text(item.evidence, 4000),
            ...(call && { call: { tool: text(call.tool, 100), input: text(call.input, 2000), output: text(call.output, 8000), ...(call.failed === true && { failed: true }) } }),
            ...(screenshot && { screenshot }),
            ...(typeof item.file === "string" && item.file && { file: text(item.file, 300) }),
        };
    });

//-- a hand-in as written by a receiver's runtime, or undefined when it isn't one
export const readHandIn = (value: unknown): HandInContent | undefined => {
    const body = record(value);
    if (!body || !Array.isArray(body.evidence)) return undefined;
    const optional = (key: string) => (typeof body[key] === "string" && body[key] ? { [key]: text(body[key], 2000) } : {});
    const url = typeof body.deployedUrl === "string" && /^https?:\/\//.test(body.deployedUrl) ? body.deployedUrl : undefined;
    return {
        evidence: readEvidence(body.evidence),
        sources: list(body.sources).flatMap((item) => (typeof item.taskId === "string" ? [{ taskId: item.taskId, by: text(item.by, 100), summary: text(item.summary, 300), evidence: readEvidence(item.evidence) }] : [])),
        ...(url && { deployedUrl: url }),
        deliverables: list(body.deliverables).map((item) => ({ name: text(item.name, 200), content: typeof item.content === "string" ? item.content : "" })),
        ...optional("effort"),
        ...optional("deviations"),
        ...optional("risks"),
    };
};

//-- why a receiver gave up on a task: its last error, and how many times it tried
export interface FailureContent {
    error: string;
    tries: number;
}

export const readFailure = (value: unknown): FailureContent | undefined => {
    const body = record(value);
    if (!body || typeof body.error !== "string") return undefined;
    return { error: text(body.error, 1000), tries: Number(body.tries) || 0 };
};

//-- a review record, or undefined when it isn't one
export const readReview = (value: unknown): ReviewContent | undefined => {
    const body = record(value);
    if (!body || !Array.isArray(body.criteria) || typeof body.feedback !== "string") return undefined;
    return {
        criteria: list(body.criteria).flatMap((item) => (isMet(item.met) ? [{ criterion: Number(item.criterion) || 0, met: item.met, ...(typeof item.note === "string" && item.note && { note: text(item.note, 600) }) }] : [])),
        feedback: text(body.feedback, 4000),
        ...(typeof body.agreed === "string" && body.agreed && { agreed: text(body.agreed, 600) }),
        ...(typeof body.smokeTested === "string" && body.smokeTested && { smokeTested: text(body.smokeTested, 500) }),
    };
};
