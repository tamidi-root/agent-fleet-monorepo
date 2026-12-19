import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useCallback, useEffect, useState } from "react";

import {
    BUDGET_CAP_REASON,
    contentContext,
    type CriterionMet,
    type EvidenceItem,
    fromBase64Url,
    type FailureContent,
    type HandInContent,
    randomBytes,
    readFailure,
    readHandIn,
    readReview,
    type ReviewContent,
    ReviewVerdict,
    type RuntimeTask,
    type RuntimeTaskEvent,
    sealJson,
    TaskApi,
    type TaskContent,
    TaskEventType,
    type TaskFileRef,
    TaskKind,
    TaskStatus,
    tenantRecipient,
    tenantWriter,
    toBase64Url,
} from "common";

import { type CompanyKeys } from "../helpers/agent-keys";
import { unlockedKeys, unlockedTenantId } from "../helpers/keys";
import { notify } from "../helpers/notify";
import { useChatPanel } from "../helpers/chat-panel";
import { holder, open, readContent, type Row, STATUS_BADGE, type TeamRef } from "../helpers/task-view";
import { Icon } from "ui";

import { ImagePreview } from "./image-preview";
import { Markdown } from "./markdown";
import { useIsOwner } from "./console-shell";
import { AgentChatLink } from "./agent-chat-link";
import { MemberAvatar, ProjectsDialog } from "./projects-common";

import "./project-tasks.css";

//-- The company's tasks as a board (design/task-loop-plan.md §9): a column per status, a compact card per task, and the
//-- task opened in a dialog, its content decrypted in the browser with the company key. The owner reviews from there.

const newRef = () => toBase64Url(randomBytes(16)).slice(0, 22);
const day = (at?: number) => (at ? new Date(at).toLocaleDateString() : "—");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

//-- "5 hours ago" / "in 2 days": hours under three days, days beyond (minutes under an hour), in the console's language
const relative = (at: number, language: string) => {
    const format = new Intl.RelativeTimeFormat(language, { numeric: "always" });
    const diff = at - Date.now();
    const size = Math.abs(diff);
    if (size < HOUR) return format.format(Math.round(diff / 60_000), "minute");
    if (size < 3 * DAY) return format.format(Math.round(diff / HOUR), "hour");
    return format.format(Math.round(diff / DAY), "day");
};

//-- the board's columns, in the order work moves: waiting on other tasks is still under way, and failed work is stuck
//-- too (each with a tag on its card)
const COLUMNS: { status: TaskStatus; holds: TaskStatus[] }[] = [
    { status: TaskStatus.READY, holds: [TaskStatus.READY] },
    { status: TaskStatus.IN_PROGRESS, holds: [TaskStatus.IN_PROGRESS, TaskStatus.WAITING] },
    { status: TaskStatus.BLOCKED, holds: [TaskStatus.BLOCKED, TaskStatus.FAILED] },
    { status: TaskStatus.REVIEW, holds: [TaskStatus.REVIEW] },
    { status: TaskStatus.DONE, holds: [TaskStatus.DONE] },
];

const sealFor = (keys: CompanyKeys, value: unknown, context: string, agentIds: string[]) =>
    sealJson(value, { context, recipients: [tenantRecipient(unlockedKeys()), ...keys.recipientsOf(agentIds)], writer: tenantWriter(unlockedKeys()) });

//-- a screenshot from a hand-in: fetched from the space of the task it belongs to, decrypted here
function Screenshot({ taskId, file }: { taskId: string; file: TaskFileRef }) {
    const [url, setUrl] = useState<string>();
    const [previewing, setPreviewing] = useState(false);
    const closePreview = useCallback(() => setPreviewing(false), []);
    useEffect(() => {
        let objectUrl: string | undefined;
        void (async () => {
            const signed = await getAPI(TaskApi).fileUrl(taskId, { objectKey: file.objectKey });
            if (!signed) return;
            const aes = await crypto.subtle.importKey("raw", fromBase64Url(file.key), "AES-GCM", false, ["decrypt"]);
            const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(file.nonce) }, aes, await (await fetch(signed.url)).arrayBuffer());
            objectUrl = URL.createObjectURL(new Blob([plain], { type: file.type }));
            setUrl(objectUrl);
        })();
        return () => {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [taskId, file]);
    if (!url) return <span className="meta">{file.name}</span>;
    return (
        <>
            <button type="button" onClick={() => setPreviewing(true)} aria-label={getText(<Tlt id="team.chat.preview" data={{ name: file.name }} />)} style={{ padding: 0, border: 0, background: "none", cursor: "zoom-in", display: "block", marginTop: 4 }}>
                <img src={url} alt={file.name} style={{ maxWidth: 420, maxHeight: 300, borderRadius: 4, display: "block" }} />
            </button>
            {previewing && <ImagePreview url={url} name={file.name} onClose={closePreview} />}
        </>
    );
}

//-- what backs a piece of evidence, folded: the recorded call (command and output), a screenshot, a file
function Proof({ taskId, item }: { taskId: string; item: EvidenceItem }) {
    return (
        <>
            {item.call && (
                <details className="task-fold">
                    <summary><Tlt id={item.call.failed ? "team.tasks.evidence.callFailed" : "team.tasks.evidence.call"} data={{ tool: item.call.tool, input: item.call.input.slice(0, 80) }} /></summary>
                    <pre className="code task-code">{item.call.input}</pre>
                    <pre className="code task-code">{item.call.output}</pre>
                </details>
            )}
            {item.screenshot && <Screenshot taskId={taskId} file={item.screenshot} />}
            {item.file && <span className="meta"><Tlt id="team.tasks.evidence.file" data={{ name: item.file }} /></span>}
        </>
    );
}

//-- a part's evidence, in a parent's hand-in
function EvidenceList({ taskId, items }: { taskId: string; items: EvidenceItem[] }) {
    return (
        <ul style={{ margin: "4px 0", paddingLeft: 20 }}>
            {items.map((item, index) => (
                <li key={index} style={{ marginBottom: 4 }}>
                    <strong>{item.criterion + 1}.</strong> {item.evidence} <Proof taskId={taskId} item={item} />
                </li>
            ))}
        </ul>
    );
}

//-- met, partly met, not met, blocked on someone else: a mark in its colour (unreviewed: a dash)
const MET_MARK: Record<CriterionMet, { mark: string; className: string }> = {
    yes: { mark: "✓", className: "met-yes" },
    partly: { mark: "◐", className: "met-partly" },
    no: { mark: "✗", className: "met-no" },
    blocked: { mark: "⏸", className: "met-blocked" },
};
function MetMark({ met }: { met?: CriterionMet }) {
    if (!met) return <span className="met-mark met-none" aria-label={getText(<Tlt id="projects.tasks.notReviewed" />)}>–</span>;
    return <span className={`met-mark ${MET_MARK[met].className}`} aria-label={getText(<Tlt id={`team.tasks.met.${met}`} />)}>{MET_MARK[met].mark}</span>;
}

//-- why the runtime (or the platform, at too many reopens) failed a task: a known reason has its own words
const FAILED_REASONS = ["keeps-crashing", "no-result", "parts-failed", "reopened-too-often"];
const failedReason = (reason?: string) => (reason && FAILED_REASONS.includes(reason) ? `projects.tasks.failedBecause.${reason}` : undefined);

type EventView = { event: RuntimeTaskEvent; handIn?: HandInContent; review?: ReviewContent; failure?: FailureContent };
//-- a hand-in and the review that answered it (none yet: waiting for review)
type Round = { handIn: EventView; review?: EventView };

//-- the history, oldest first: rounds of hand-in and review, and the re-estimates and revisions between them
const historyOf = (events: EventView[]) => {
    const items: ({ round: Round; n: number } | { other: EventView })[] = [];
    let n = 0;
    for (const item of events) {
        if (item.event.type === TaskEventType.HANDED_IN) items.push({ round: { handIn: item }, n: ++n });
        else if (item.event.type === TaskEventType.REVIEWED) {
            const last = items[items.length - 1];
            if (last && "round" in last && !last.round.review) last.round.review = item;
            else items.push({ other: item });
        } else items.push({ other: item });
    }
    return items;
};

interface Opened {
    content?: TaskContent;
    events: EventView[];
    children: { task: RuntimeTask; summary?: string }[];
}

function RoundBody({ taskId, round, outcome, name }: { taskId: string; round: Round; outcome: string[]; name: (id?: string) => string }) {
    const handIn = round.handIn.handIn;
    const review = round.review?.review;
    if (!handIn) return <div className="task-round-body"><span className="meta"><Tlt id="team.tasks.unreadable" /></span></div>;
    const criteria = outcome.length ? outcome.map((_, index) => index) : [...new Set(handIn.evidence.map((item) => item.criterion))];
    return (
        <div className="task-round-body">
            <div className="task-round-grid" role="table">
                <div role="row" className="task-round-row task-round-headrow">
                    <span role="columnheader">#</span>
                    <span role="columnheader" className="lbl"><Tlt id="projects.tasks.evidenceOf" data={{ name: name(round.handIn.event.byAgentId) }} /></span>
                </div>
                {criteria.map((index) => {
                    const verdict = review?.criteria.find((item) => item.criterion === index);
                    return (
                        <div role="row" key={index} className="task-round-row">
                            {/* the criterion's number, and the reviewer's mark under it */}
                            <span role="cell" className="task-round-num">
                                <span className="meta" title={outcome[index]}>{index + 1}</span>
                                {round.review && <MetMark met={verdict?.met} />}
                            </span>
                            <span role="cell">
                                {handIn.evidence.filter((item) => item.criterion === index).map((item, at) => (
                                    <span key={at} style={{ display: "block" }}>
                                        {item.evidence} <Proof taskId={taskId} item={item} />
                                    </span>
                                ))}
                                {verdict?.note && <span className="task-verdict-note">{verdict.note}</span>}
                            </span>
                        </div>
                    );
                })}
            </div>
            {review && (
                <div>
                    <span className="lbl"><Tlt id="projects.tasks.feedback" /></span>
                    {review.smokeTested ? (
                        <span className="meta"> · <Tlt id="team.tasks.review.smokeTested" data={{ url: review.smokeTested }} /></span>
                    ) : (
                        <span className="meta"> · <Tlt id="team.tasks.review.fromEvidence" /></span>
                    )}
                    <Markdown text={review.feedback} />
                </div>
            )}
            {handIn.deployedUrl && (
                <span className="meta">
                    <Tlt id="team.tasks.deployed" />{" "}
                    <a href={handIn.deployedUrl} target="_blank" rel="noreferrer noopener">{handIn.deployedUrl}</a>
                </span>
            )}
            {handIn.sources?.map((source) => (
                <details key={source.taskId} className="task-fold">
                    <summary><Tlt id="team.tasks.sources" data={{ name: source.by, summary: source.summary }} /></summary>
                    <EvidenceList taskId={source.taskId} items={source.evidence} />
                </details>
            ))}
            {handIn.deliverables?.map((file) => (
                <details key={file.name} className="task-fold">
                    <summary className="mono">{file.name}</summary>
                    {file.name.endsWith(".md") ? <Markdown text={file.content} /> : <pre className="code task-code">{file.content}</pre>}
                </details>
            ))}
        </div>
    );
}

export function TaskDialog({
    task,
    summary,
    trail,
    team,
    keys,
    onChange,
    onOpenTask,
    canOpen,
    onClose,
}: {
    task: RuntimeTask;
    summary?: string;
    trail: Row[];
    team: TeamRef[];
    keys: CompanyKeys;
    onChange: () => void;
    onOpenTask: (id: string) => void;
    canOpen: (id: string) => boolean;
    onClose: () => void;
}) {
    const [opened, setOpened] = useState<Opened>();
    const name = (id?: string) => (id ? team.find((member) => member.id === id)?.name || "?" : getText(<Tlt id="team.tasks.owner" />));
    const [language] = useLanguage();
    const [openedAt] = useState(() => Date.now());
    const when = (at: number) => <span title={new Date(at).toLocaleString()}>{relative(at, language)}</span>;
    //-- an agent opens its chat (the task closes first); the tenant owner is only shown
    const person = (id?: string) => {
        const who = holder(id, team);
        const shown = (
            <>
                <MemberAvatar agent={who} style={{ width: 24, height: 24, fontSize: 10 }} />
                <span style={{ fontSize: 14, color: "var(--ink)" }}>{who.name}</span>
            </>
        );
        return id && team.some((member) => member.id === id) ? (
            <AgentChatLink agent={{ id, ...who }} onOpen={onClose} style={{ gap: 8 }}>{shown}</AgentChatLink>
        ) : (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>{shown}</span>
        );
    };
    const tenantId = unlockedTenantId();

    const load = useCallback(async () => {
        const detail = await getAPI(TaskApi).detail(task.id);
        if (!detail) return;
        const content = await open(keys, detail.task.content, contentContext.task(tenantId, task.ref, "content"), readContent);
        const events: Opened["events"] = [];
        for (const event of detail.events) {
            const context = contentContext.taskEvent(tenantId, task.ref, event.ref);
            if (event.type === TaskEventType.HANDED_IN) events.push({ event, handIn: await open(keys, event.envelope, context, readHandIn) });
            else if (event.type === TaskEventType.REVIEWED) events.push({ event, review: await open(keys, event.envelope, context, readReview) });
            else if (event.type === TaskEventType.FAILED && event.envelope) events.push({ event, failure: await open(keys, event.envelope, context, readFailure) });
            else events.push({ event });
        }
        const children = [];
        for (const child of detail.children) {
            children.push({ task: child, summary: (await open(keys, child.content, contentContext.task(tenantId, child.ref, "content"), readContent))?.summary });
        }
        setOpened({ ...(content && { content }), events, children });
    }, [keys, task.id, task.ref, tenantId]);

    useEffect(() => {
        void load();
    }, [load, task.status]);

    //-- the owner reviews what they gave: accept here, or ask for changes in the chat (the message is the feedback)
    const reviewable = task.status === TaskStatus.REVIEW && !!task.createdByUserId && !!opened?.content;
    const { openChat } = useChatPanel();
    //-- the request in flight: its button spins, the others wait
    const [busy, setBusy] = useState<"continue" | "accept" | "mark">();
    const holderAgent = task.ownerAgentId ? team.find((member) => member.id === task.ownerAgentId) : undefined;
    //-- stopped at the spending cap, or failed work given by no other task: the tenant owner gives it another attempt
    const capped = task.status === TaskStatus.BLOCKED && task.reason === BUDGET_CAP_REASON;
    const failed = task.status === TaskStatus.FAILED;
    const failedWhy = failed ? failedReason(task.reason) : undefined;
    const retryable = capped || (failed && task.kind === TaskKind.WORK && !task.parentId);
    const owner = useIsOwner();
    const continueTask = async () => {
        if (busy) return;
        setBusy("continue");
        try {
            if (await getAPI(TaskApi).continueTask(task.id)) {
                notify({ message: getText(<Tlt id={capped ? "team.list.spend.continued" : "projects.tasks.retried"} data={{ name: holderAgent?.name || "" }} />), kind: "ok" });
                onChange();
            }
        } finally {
            setBusy(undefined);
        }
    };
    const copyId = async () => {
        try {
            await navigator.clipboard.writeText(task.id);
            notify({ message: getText(<Tlt id="projects.tasks.idCopied" />), kind: "ok" });
        } catch {
            notify({ message: getText(<Tlt id="projects.tasks.idNotCopied" />), kind: "error" });
        }
    };
    //-- the tenant owner closes a task in review, blocked or failed by hand: done, or cancelled with its open subtasks
    const markable = owner && [TaskStatus.REVIEW, TaskStatus.BLOCKED, TaskStatus.FAILED].includes(task.status);
    const [marking, setMarking] = useState<"menu" | "confirm">();
    useEffect(() => {
        if (marking !== "menu") return;
        const close = () => setMarking(undefined);
        window.addEventListener("click", close);
        return () => window.removeEventListener("click", close);
    }, [marking]);
    const keep = useCallback(() => setMarking(undefined), []);
    const mark = async (status: TaskStatus) => {
        if (busy) return;
        setMarking(undefined);
        setBusy("mark");
        try {
            if (!(await getAPI(TaskApi).mark(task.id, { status }))) throw new Error("not saved");
            onChange();
        } catch {
            notify({ message: getText(<Tlt id="projects.tasks.markFailed" />), kind: "error" });
        } finally {
            setBusy(undefined);
        }
    };
    const record = async (verdict: ReviewVerdict, review: ReviewContent) => {
        const ref = newRef();
        const envelope = await sealFor(keys, review, contentContext.taskEvent(unlockedTenantId(), task.ref, ref), task.ownerAgentId ? [task.ownerAgentId] : []);
        if (!(await getAPI(TaskApi).review(task.id, { review: { ref, verdict, envelope } }))) throw new Error("not recorded");
        onChange();
    };
    const accept = async () => {
        if (busy) return;
        setBusy("accept");
        try {
            await record(ReviewVerdict.ACCEPT, { criteria: (opened?.content?.outcome || []).map((_, criterion) => ({ criterion, met: "yes" })), feedback: "Accepted." });
        } catch {
            notify({ message: getText(<Tlt id="projects.tasks.acceptFailed" />), kind: "error" });
        } finally {
            setBusy(undefined);
        }
    };
    const chatAbout = (review: boolean) => {
        if (!holderAgent) return;
        onClose();
        openChat(holderAgent, {
            id: task.id,
            summary: summary || "",
            ...(review && { review: { record: (text: string) => record(ReviewVerdict.REOPEN, { criteria: [], feedback: text }) } }),
        });
    };
    const history = historyOf(opened?.events || []);
    const rounds = history.flatMap((item) => ("round" in item ? [item.round] : []));
    const lastHandIn = rounds[rounds.length - 1]?.handIn;
    const lastReview = [...rounds].reverse().find((round) => round.review)?.review;
    const lastFailure = failed ? [...(opened?.events || [])].reverse().find((item) => item.event.type === TaskEventType.FAILED) : undefined;
    //-- a date gone by on work not finished shows as late
    const unfinished = ![TaskStatus.DONE, TaskStatus.FAILED, TaskStatus.CANCELLED].includes(task.status);
    const late = (at?: number) => unfinished && !!at && at < openedAt;
    return (
        <ProjectsDialog labelledBy="td-h" width={960} onClose={marking === "confirm" ? keep : onClose}>
            {/* the header spans the body's full width: the close button sits over its corner, beside the first line only */}
            <div style={{ position: "relative" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
                    {trail.length > 0 && (
                        <nav aria-label={getText(<Tlt id="projects.tasks.trail" />)} style={{ paddingRight: 44 }}>
                            <ol className="task-trail">
                                {trail.map((row) => (
                                    <li key={row.task.id}>
                                        <button type="button" className="task-link" title={row.summary} onClick={() => onOpenTask(row.task.id)}>
                                            {row.summary || getText(<Tlt id="team.tasks.unreadable" />)}
                                        </button>
                                    </li>
                                ))}
                                <li aria-current="page"><span className="task-trail-here" title={summary}>{summary || getText(<Tlt id="team.tasks.unreadable" />)}</span></li>
                            </ol>
                        </nav>
                    )}
                    <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", paddingRight: trail.length > 0 ? 0 : 44 }}>
                        {/* the task's id, to name it in another task or a chat */}
                        <span className="task-id">
                            <span className="mono" title={getText(<Tlt id="projects.tasks.id" />)}>{task.id}</span>
                            <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.tasks.copyId" />)} title={getText(<Tlt id="projects.tasks.copyId" />)} onClick={() => void copyId()}>
                                <Icon name="copy" size={14} />
                            </button>
                        </span>
                        <span className="b idle"><Tlt id={`team.tasks.level.${task.level || task.kind}`} /></span>
                        <span className={`b ${STATUS_BADGE[task.status]}`}>
                            <span className="d" />
                            <Tlt id={`team.tasks.status.${task.status}`} />
                        </span>
                        {task.tags?.map((tag) => <span key={tag} className="task-tag">{tag}</span>)}
                        {capped && <span className="b wait" title={getText(<Tlt id="team.list.spend.cappedHelp" />)}><Tlt id="team.list.spend.capped" /></span>}
                        {failedWhy && <span className="b off"><Tlt id={failedWhy} /></span>}
                        {retryable && owner && (
                            <button className="btn secondary" type="button" disabled={!!busy} aria-busy={busy === "continue"} onClick={continueTask} style={{ height: 26, padding: "0 10px", fontSize: 12 }}>
                                <Tlt id={capped ? "team.list.spend.continue" : "projects.tasks.retry"} />
                            </button>
                        )}
                    </span>
                    <h2 id="td-h" className="mono" style={{ margin: 0, fontSize: 18, lineHeight: "26px", fontWeight: 500 }}>{summary || getText(<Tlt id="team.tasks.unreadable" />)}</h2>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }} aria-label={getText(<Tlt id="projects.tasks.givenTo" data={{ giver: name(task.createdByAgentId), holder: name(task.ownerAgentId) }} />)}>
                            {person(task.createdByAgentId)}
                            <span className="meta" aria-hidden="true">→</span>
                            {person(task.ownerAgentId)}
                        </span>
                        <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            {reviewable && holderAgent && (
                                <>
                                    <button className="btn secondary sm" type="button" disabled={!!busy} onClick={() => chatAbout(true)}><Tlt id="projects.tasks.requestChanges" /></button>
                                    <button className="btn primary sm" type="button" disabled={!!busy} aria-busy={busy === "accept"} onClick={() => void accept()}><Tlt id="projects.tasks.accept" /></button>
                                </>
                            )}
                            {!reviewable && holderAgent && (
                                <button className="btn secondary sm" type="button" onClick={() => chatAbout(false)}><Tlt id="projects.tasks.ask" data={{ name: holderAgent.name }} /></button>
                            )}
                            {markable && (
                                <span style={{ position: "relative" }}>
                                    <button className="btn secondary sm" type="button" disabled={!!busy} aria-busy={busy === "mark"} aria-haspopup="menu" aria-expanded={marking === "menu"}
                                        onClick={(event) => { event.stopPropagation(); setMarking(marking === "menu" ? undefined : "menu"); }}>
                                        <Tlt id="projects.tasks.markAs" /> ▾
                                    </button>
                                    {marking === "menu" && (
                                        <div role="menu" className="task-mark-menu">
                                            <button role="menuitem" type="button" className="mitem" onClick={() => void mark(TaskStatus.DONE)}><span className="task-mark-sq done" aria-hidden="true" /><Tlt id="projects.tasks.mark.DONE" /></button>
                                            <button role="menuitem" type="button" className="mitem" onClick={(event) => { event.stopPropagation(); setMarking("confirm"); }}><span className="task-mark-sq cancelled" aria-hidden="true" /><Tlt id="projects.tasks.mark.CANCELLED" /></button>
                                        </div>
                                    )}
                                </span>
                            )}
                        </span>
                    </div>
                    <span className="meta">
                        <Tlt id="projects.tasks.given" /> {when(task.createdAt)}
                        {" · "}
                        {task.estimate ? (
                            <span className={late(task.estimate) ? "task-late" : undefined}><Tlt id={late(task.estimate) ? "projects.tasks.estimatePassed" : "projects.tasks.estimate"} /> {when(task.estimate)}</span>
                        ) : (
                            <Tlt id="projects.tasks.noEstimate" />
                        )}
                        {task.deadline && (
                            <>
                                {" · "}
                                <span className={late(task.deadline) ? "task-late" : undefined}><Tlt id={late(task.deadline) ? "projects.tasks.deadlinePassed" : "projects.tasks.deadline"} /> {when(task.deadline)}</span>
                            </>
                        )}
                        {task.reopens > 0 && <> · <Tlt id="team.tasks.reopens" data={{ count: String(task.reopens) }} /></>}
                    </span>
                </div>
                <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.tasks.close" />)} onClick={onClose} style={{ width: 32, padding: 0, position: "absolute", top: 0, right: 0 }}>
                    <Icon name="close" size={16} />
                </button>
            </div>
            {!opened && <span className="help"><Tlt id="projects.tasks.loading" /></span>}
            {lastFailure?.failure && (
                <section className="task-section">
                    <h3 className="task-section-head">
                        <span className="lbl"><Tlt id="projects.tasks.whyFailed" /></span>
                        <span className="meta"><Tlt id="projects.tasks.failedAfter" data={{ count: String(lastFailure.failure.tries) }} /></span>
                    </h3>
                    <pre className="task-failure">{lastFailure.failure.error}</pre>
                </section>
            )}
            {opened?.content && (
                <section className="task-section">
                    <h3 className="task-section-head">
                        <span className="lbl"><Tlt id="team.tasks.outcome" /></span>
                        <span className="meta">
                            {lastReview?.review ? (
                                <Tlt id="projects.tasks.latestReview" data={{ met: String(lastReview.review.criteria.filter((item) => item.met === "yes").length), total: String(opened.content.outcome.length) }} />
                            ) : (
                                <Tlt id="projects.tasks.notReviewed" />
                            )}
                        </span>
                    </h3>
                    <ol className="task-criteria">
                        {opened.content.outcome.map((criterion, index) => {
                            const evidence = lastHandIn?.handIn?.evidence.filter((item) => item.criterion === index) || [];
                            const verdict = lastReview?.review?.criteria.find((item) => item.criterion === index);
                            return (
                                <li key={index}>
                                    <details className="task-criterion">
                                        <summary>
                                            <MetMark met={verdict?.met} />
                                            <span>{index + 1}. {criterion}</span>
                                        </summary>
                                        <div className="task-criterion-body">
                                            {evidence.length > 0 && (
                                                <div>
                                                    <span className="lbl"><Tlt id="projects.tasks.latestEvidence" /></span>
                                                    {evidence.map((item, at) => <p key={at} style={{ margin: "4px 0" }}>{item.evidence} <Proof taskId={task.id} item={item} /></p>)}
                                                </div>
                                            )}
                                            {verdict?.note && (
                                                <div>
                                                    <span className="lbl"><Tlt id="projects.tasks.reviewerNote" data={{ name: name(lastReview?.event.byAgentId) }} /></span>
                                                    <p style={{ margin: "4px 0" }}>{verdict.note}</p>
                                                </div>
                                            )}
                                            {!evidence.length && !verdict?.note && <span className="meta"><Tlt id="projects.tasks.noEvidence" /></span>}
                                        </div>
                                    </details>
                                </li>
                            );
                        })}
                    </ol>
                    {opened.content.context && <span className="help">{opened.content.context}</span>}
                </section>
            )}
            {[
                { key: "subtasks", rows: opened?.children.filter((child) => child.task.kind === TaskKind.WORK) || [] },
                { key: "questions", rows: opened?.children.filter((child) => child.task.kind !== TaskKind.WORK) || [] },
            ]
                .filter((group) => group.rows.length)
                .map((group) => (
                    <section key={group.key} className="task-section">
                        <h3 className="task-section-head">
                            <span className="lbl"><Tlt id={`projects.tasks.${group.key}`} data={{ count: String(group.rows.length) }} /></span>
                        </h3>
                        <ul className="task-rows">
                            {group.rows.map(({ task: child, summary: childSummary }) => {
                                const who = holder(child.ownerAgentId, team);
                                const line = (
                                    <>
                                        <span title={who.name}>
                                            <MemberAvatar agent={who} style={{ width: 20, height: 20, fontSize: 9 }} />
                                        </span>
                                        <span className="task-row-title" title={childSummary}>{childSummary || getText(<Tlt id="team.tasks.unreadable" />)}</span>
                                        <span className={`b ${STATUS_BADGE[child.status]}`}>
                                            <span className="d" />
                                            <Tlt id={`team.tasks.status.${child.status}`} />
                                        </span>
                                    </>
                                );
                                return (
                                    <li key={child.id}>
                                        {canOpen(child.id) ? (
                                            <button type="button" className="task-row" onClick={() => onOpenTask(child.id)}>{line}</button>
                                        ) : (
                                            <details className="task-row-fold">
                                                <summary className="task-row">{line}</summary>
                                                <p className="task-row-full">{childSummary}</p>
                                            </details>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                ))}
            {!!history.length && (
                <section className="task-section">
                    <h3 className="task-section-head">
                        <span className="lbl"><Tlt id="projects.tasks.history" /></span>
                    </h3>
                    {[...history].reverse().map((item, index) =>
                        "round" in item ? (
                            <details key={item.round.handIn.event.id} className="task-round" open={index === 0} data-testid="task-event">
                                <summary>
                                    <strong><Tlt id="projects.tasks.round" data={{ n: String(item.n) }} /></strong>
                                    <span className="meta">
                                        {" · "}
                                        <Tlt id="projects.tasks.handedIn" data={{ name: name(item.round.handIn.event.byAgentId), when: relative(item.round.handIn.event.createdAt, language) }} />
                                        {" · "}
                                        {item.round.review ? (
                                            <Tlt
                                                id="projects.tasks.reviewed"
                                                data={{
                                                    verdict: getText(<Tlt id={`team.tasks.verdict.${item.round.review.event.verdict || ReviewVerdict.REOPEN}`} />),
                                                    name: name(item.round.review.event.byAgentId),
                                                    when: relative(item.round.review.event.createdAt, language),
                                                }}
                                            />
                                        ) : (
                                            <Tlt id="projects.tasks.awaitingReview" />
                                        )}
                                    </span>
                                </summary>
                                <RoundBody taskId={task.id} round={item.round} outcome={opened?.content?.outcome || []} name={name} />
                            </details>
                        ) : (
                            <p key={item.other.event.id} className="meta" style={{ margin: "6px 0" }}>
                                <Tlt id={`team.tasks.event.${item.other.event.type}`} data={{ name: name(item.other.event.byAgentId) }} /> · {relative(item.other.event.createdAt, language)}
                                {item.other.event.estimate && <> · {day(item.other.event.estimate)}</>}
                            </p>
                        ),
                    )}
                </section>
            )}
            {marking === "confirm" && (
                <ProjectsDialog labelledBy="tc-h" width={440} onClose={keep}>
                    <h2 id="tc-h" className="mono" style={{ margin: 0, fontSize: 18, lineHeight: "26px", fontWeight: 500 }}><Tlt id="projects.tasks.cancelTitle" /></h2>
                    <p style={{ margin: 0, color: "var(--ink-muted)", lineHeight: "22px" }}><Tlt id="projects.tasks.cancelConfirm" /></p>
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                        <button className="btn ghost" type="button" autoFocus onClick={keep}><Tlt id="projects.tasks.cancelKeep" /></button>
                        <button className="btn danger" type="button" disabled={!!busy} onClick={() => void mark(TaskStatus.CANCELLED)}><Tlt id="projects.tasks.cancelDo" /></button>
                    </div>
                </ProjectsDialog>
            )}
        </ProjectsDialog>
    );
}


//-- a compact card: who holds it and what it is, with its subtasks (who holds each, and where it is)
function TaskCard({ row, subtasks, team, onOpen }: { row: Row; subtasks: Row[]; team: TeamRef[]; onOpen: () => void }) {
    const owner = holder(row.task.ownerAgentId, team);
    return (
        <li style={{ listStyle: "none" }}>
            <button type="button" className="task-card" onClick={onOpen} aria-haspopup="dialog">
                <span className="task-card-head">
                    <span title={owner.name}>
                        <MemberAvatar agent={owner} style={{ width: 22, height: 22, fontSize: 10 }} />
                    </span>
                    <span className="task-card-title">{row.summary || getText(<Tlt id="team.tasks.unreadable" />)}</span>
                </span>
                {!!row.task.tags?.length && (
                    <span className="task-tags">
                        {row.task.tags.map((tag) => <span key={tag} className="task-tag">{tag}</span>)}
                    </span>
                )}
                {row.task.status === TaskStatus.WAITING && (
                    <span className="b wait task-card-tag"><Tlt id="projects.tasks.waitingOn" data={{ count: String(row.task.waitingOn.length) }} /></span>
                )}
                {row.task.status === TaskStatus.FAILED && (
                    <span className="b off task-card-tag"><Tlt id={failedReason(row.task.reason) || "team.tasks.status.FAILED"} /></span>
                )}
                {row.task.status === TaskStatus.BLOCKED && row.task.reason === BUDGET_CAP_REASON && (
                    <span className="b wait task-card-tag"><Tlt id="team.list.spend.capped" /></span>
                )}
                {!!subtasks.length && (
                    <span className="task-card-subs">
                        {subtasks.map((sub) => {
                            const who = holder(sub.task.ownerAgentId, team);
                            return (
                                <span key={sub.task.id} className="task-card-sub">
                                    <span title={who.name}>
                                        <MemberAvatar agent={who} style={{ width: 16, height: 16, fontSize: 8 }} />
                                    </span>
                                    <span className="task-card-sub-title">{sub.summary || getText(<Tlt id="team.tasks.unreadable" />)}</span>
                                    <span className={`task-card-sub-status s-${sub.task.status.toLowerCase()}`}><Tlt id={`team.tasks.status.${sub.task.status}`} /></span>
                                </span>
                            );
                        })}
                    </span>
                )}
            </button>
        </li>
    );
}

//-- One page of tasks as a board: a column per status; a subtask on its parent's card when the parent is on the page.
export function TaskBoard({ rows, team, onOpen }: { rows: Row[]; team: TeamRef[]; onOpen: (id: string) => void }) {
    const ids = new Set(rows.map((row) => row.task.id));
    const roots = rows.filter((row) => !row.task.parentId || !ids.has(row.task.parentId));
    const subtasksOf = (id: string) => rows.filter((row) => row.task.parentId === id).reverse();
    return (
        <div className="task-board" role="list" aria-label={getText(<Tlt id="projects.tasks.board" />)}>
            {COLUMNS.map(({ status, holds }) => {
                const inColumn = roots.filter((row) => holds.includes(row.task.status));
                return (
                    <section key={status} role="listitem" className="task-column" aria-labelledby={`tc-${status}`}>
                        <h3 id={`tc-${status}`} style={{ margin: 0, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <span className={`b ${STATUS_BADGE[status]}`}>
                                <span className="d" />
                                <Tlt id={`team.tasks.status.${status}`} />
                            </span>
                            <span className="meta">{inColumn.length}</span>
                        </h3>
                        <ul style={{ margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                            {inColumn.map((row) => <TaskCard key={row.task.id} row={row} subtasks={subtasksOf(row.task.id)} team={team} onOpen={() => onOpen(row.task.id)} />)}
                        </ul>
                    </section>
                );
            })}
        </div>
    );
}
