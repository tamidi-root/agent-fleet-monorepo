import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useCallback, useEffect, useState } from "react";

import {
    AgentApi,
    checkTaskContent,
    contentContext,
    type CriterionMet,
    type EvidenceItem,
    fromBase64Url,
    type HandInContent,
    openJson,
    randomBytes,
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
    tenantReader,
    tenantRecipient,
    tenantWriter,
    toBase64Url,
    RealtimeEventType,
} from "common";

import { type CompanyKeys, loadCompanyKeys } from "../helpers/agent-keys";
import { unlockedKeys, unlockedTenantId } from "../helpers/keys";
import { notify } from "../helpers/notify";
import { useChatPanel } from "../helpers/chat-panel";
import { useRealtime } from "../helpers/realtime";
import { Icon } from "ui";

import { Markdown } from "./markdown";
import { MemberAvatar, ProjectsDialog } from "./projects-common";

import "./project-tasks.css";

//-- A project's tasks as a board (design/task-loop-plan.md §9): a column per status, a compact card per task, and the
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

interface TeamRef {
    id: string;
    name: string;
    avatarUrl?: string;
}

//-- the board's columns, in the order work moves: waiting on other tasks is still under way, and failed work is stuck
//-- too (each with a tag on its card)
const COLUMNS: { status: TaskStatus; holds: TaskStatus[] }[] = [
    { status: TaskStatus.READY, holds: [TaskStatus.READY] },
    { status: TaskStatus.IN_PROGRESS, holds: [TaskStatus.IN_PROGRESS, TaskStatus.WAITING] },
    { status: TaskStatus.BLOCKED, holds: [TaskStatus.BLOCKED, TaskStatus.FAILED] },
    { status: TaskStatus.REVIEW, holds: [TaskStatus.REVIEW] },
    { status: TaskStatus.DONE, holds: [TaskStatus.DONE] },
];
//-- Done shows the last week's, unless asked for all
const DONE_RECENT_MS = 7 * 24 * 60 * 60 * 1000;

//-- a status's badge colour: not started, under way, waiting on others, stuck, to check, finished
const STATUS_BADGE: Record<TaskStatus, string> = {
    [TaskStatus.READY]: "idle",
    [TaskStatus.IN_PROGRESS]: "act",
    [TaskStatus.WAITING]: "wait",
    [TaskStatus.BLOCKED]: "off",
    [TaskStatus.REVIEW]: "review",
    [TaskStatus.DONE]: "okb",
    [TaskStatus.FAILED]: "off",
};

//-- opened with the company key and checked against its shape; anything else shows as unreadable
const open = async <T,>(keys: CompanyKeys, envelope: RuntimeTask["content"] | undefined, context: string, read: (value: unknown) => T | undefined): Promise<T | undefined> => {
    if (!envelope) return undefined;
    try {
        return read(await openJson(envelope, { context, reader: tenantReader(unlockedKeys()), verify: keys.verify }));
    } catch {
        return undefined;
    }
};
const readContent = (value: unknown) => {
    const checked = checkTaskContent(value);
    return "content" in checked ? checked.content : undefined;
};

const sealFor = (keys: CompanyKeys, value: unknown, context: string, agentIds: string[]) =>
    sealJson(value, { context, recipients: [tenantRecipient(unlockedKeys()), ...keys.recipientsOf(agentIds)], writer: tenantWriter(unlockedKeys()) });

//-- a screenshot from a hand-in: fetched from the space of the task it belongs to, decrypted here
function Screenshot({ taskId, file }: { taskId: string; file: TaskFileRef }) {
    const [url, setUrl] = useState<string>();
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
    return url ? <img src={url} alt={file.name} style={{ maxWidth: 420, maxHeight: 300, borderRadius: 4, display: "block", marginTop: 4 }} /> : <span className="meta">{file.name}</span>;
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

//-- met, partly met, not met: a mark in its colour (unreviewed: a dash)
const MET_MARK: Record<CriterionMet, { mark: string; className: string }> = {
    yes: { mark: "✓", className: "met-yes" },
    partly: { mark: "◐", className: "met-partly" },
    no: { mark: "✗", className: "met-no" },
};
function MetMark({ met }: { met?: CriterionMet }) {
    if (!met) return <span className="met-mark met-none" aria-label={getText(<Tlt id="projects.tasks.notReviewed" />)}>–</span>;
    return <span className={`met-mark ${MET_MARK[met].className}`} aria-label={getText(<Tlt id={`team.tasks.met.${met}`} />)}>{MET_MARK[met].mark}</span>;
}

type EventView = { event: RuntimeTaskEvent; handIn?: HandInContent; review?: ReviewContent };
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
    if (!handIn) return <span className="meta"><Tlt id="team.tasks.unreadable" /></span>;
    const criteria = outcome.length ? outcome.map((_, index) => index) : [...new Set(handIn.evidence.map((item) => item.criterion))];
    return (
        <div className="task-round-body">
            <div className="task-round-grid" role="table">
                <div role="row" className="task-round-row task-round-headrow">
                    <span role="columnheader">#</span>
                    <span role="columnheader" className="lbl"><Tlt id="projects.tasks.evidenceOf" data={{ name: name(round.handIn.event.byAgentId) }} /></span>
                    <span role="columnheader" className="lbl">{round.review ? <Tlt id="projects.tasks.verdictOf" data={{ name: name(round.review.event.byAgentId) }} /> : null}</span>
                </div>
                {criteria.map((index) => {
                    const verdict = review?.criteria.find((item) => item.criterion === index);
                    return (
                        <div role="row" key={index} className="task-round-row">
                            <span role="cell" className="meta" title={outcome[index]}>{index + 1}</span>
                            <span role="cell">
                                {handIn.evidence.filter((item) => item.criterion === index).map((item, at) => (
                                    <span key={at} style={{ display: "block" }}>
                                        {item.evidence} <Proof taskId={taskId} item={item} />
                                    </span>
                                ))}
                            </span>
                            <span role="cell">
                                {round.review && (
                                    <span style={{ display: "flex", gap: 6 }}>
                                        <MetMark met={verdict?.met} />
                                        <span>{verdict?.note}</span>
                                    </span>
                                )}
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

function TaskDialog({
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
    const person = (id?: string) => {
        const who = holder(id, team);
        return (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <MemberAvatar agent={who} style={{ width: 24, height: 24, fontSize: 10 }} />
                <span style={{ fontSize: 14, color: "var(--ink)" }}>{who.name}</span>
            </span>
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
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const holderAgent = task.ownerAgentId ? team.find((member) => member.id === task.ownerAgentId) : undefined;
    const record = async (verdict: ReviewVerdict, review: ReviewContent) => {
        const ref = newRef();
        const envelope = await sealFor(keys, review, contentContext.taskEvent(unlockedTenantId(), task.ref, ref), task.ownerAgentId ? [task.ownerAgentId] : []);
        if (!(await getAPI(TaskApi).review(task.id, { review: { ref, verdict, envelope } }))) throw new Error("not recorded");
        onChange();
    };
    const accept = async () => {
        setBusy(true);
        try {
            await record(ReviewVerdict.ACCEPT, { criteria: (opened?.content?.outcome || []).map((_, criterion) => ({ criterion, met: "yes" })), feedback: "Accepted." });
        } catch {
            notify({ message: getText(<Tlt id="projects.tasks.acceptFailed" />), kind: "error" });
        } finally {
            setBusy(false);
            setConfirming(false);
        }
    };
    const chatAbout = (review: boolean) => {
        if (!holderAgent) return;
        onClose();
        openChat(holderAgent, {
            id: task.id,
            summary: summary || "",
            ...(review && { review: { onSent: (text: string) => record(ReviewVerdict.REOPEN, { criteria: [], feedback: text }) } }),
        });
    };
    const history = historyOf(opened?.events || []);
    const rounds = history.flatMap((item) => ("round" in item ? [item.round] : []));
    const lastHandIn = rounds[rounds.length - 1]?.handIn;
    const lastReview = [...rounds].reverse().find((round) => round.review)?.review;
    //-- a date gone by on work not finished shows as late
    const unfinished = task.status !== TaskStatus.DONE && task.status !== TaskStatus.FAILED;
    const late = (at?: number) => unfinished && !!at && at < openedAt;
    return (
        <ProjectsDialog labelledBy="td-h" width={960} onClose={onClose}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
                    {trail.length > 0 && (
                        <nav aria-label={getText(<Tlt id="projects.tasks.trail" />)}>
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
                    <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <span className="b idle"><Tlt id={`team.tasks.level.${task.level || task.kind}`} /></span>
                        <span className={`b ${STATUS_BADGE[task.status]}`}>
                            <span className="d" />
                            <Tlt id={`team.tasks.status.${task.status}`} />
                        </span>
                        {task.tags?.map((tag) => <span key={tag} className="task-tag">{tag}</span>)}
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
                                    {confirming ? (
                                        <>
                                            <button className="btn primary sm" type="button" disabled={busy} onClick={() => void accept()}><Tlt id="projects.tasks.acceptConfirm" /></button>
                                            <button className="btn ghost sm" type="button" disabled={busy} onClick={() => setConfirming(false)}><Tlt id="projects.tasks.cancel" /></button>
                                        </>
                                    ) : (
                                        <button className="btn primary sm" type="button" onClick={() => setConfirming(true)}><Tlt id="projects.tasks.accept" /></button>
                                    )}
                                    <button className="btn secondary sm" type="button" disabled={busy} onClick={() => chatAbout(true)}><Tlt id="projects.tasks.requestChanges" /></button>
                                </>
                            )}
                            {!reviewable && holderAgent && (
                                <button className="btn secondary sm" type="button" onClick={() => chatAbout(false)}><Tlt id="projects.tasks.ask" data={{ name: holderAgent.name }} /></button>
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
                <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.tasks.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>
                    <Icon name="close" size={16} />
                </button>
            </div>
            {!opened && <span className="help"><Tlt id="projects.tasks.loading" /></span>}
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
        </ProjectsDialog>
    );
}

type Row = { task: RuntimeTask; summary?: string };

//-- the agent a task is with, or the owner (a question to them)
//-- an agent by id, or the owner (no agent: the owner gave it, or it is a question to them)
const holder = (agentId: string | undefined, team: TeamRef[]) => {
    const agent = agentId ? team.find((member) => member.id === agentId) : undefined;
    return { name: agent?.name || getText(<Tlt id={agentId ? "projects.tasks.unknownAgent" : "team.tasks.owner"} />), ...(agent?.avatarUrl && { avatarUrl: agent.avatarUrl }) };
};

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
                    <span className="b off task-card-tag"><Tlt id="team.tasks.status.FAILED" /></span>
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

//-- `features`: the project's tags (its PM decides them), to filter the board by; a backend from before tags sends none
export function ProjectTasks({ projectId, features }: { projectId: string; features?: string[] }) {
    const [feature, setFeature] = useState<string>();
    //-- everyone who gives or holds work, the secretary included
    const [team, setTeam] = useState<TeamRef[]>([]);
    useEffect(() => {
        void getAPI(AgentApi).listAgents().then((list) => list && setTeam(list.agents));
    }, []);
    const [tasks, setTasks] = useState<Row[]>();
    const [keys, setKeys] = useState<CompanyKeys>();
    const [openId, setOpenId] = useState<string>();
    const [allDone, setAllDone] = useState(false);
    const [shownAt] = useState(() => Date.now());
    const tenantId = unlockedTenantId();

    const load = useCallback(async () => {
        const [list, companyKeys] = await Promise.all([getAPI(TaskApi).ofProject(projectId, feature), keys ? Promise.resolve(keys) : loadCompanyKeys()]);
        if (!keys) setKeys(companyKeys);
        if (!list) return;
        const rows = [];
        for (const task of list.tasks) rows.push({ task, summary: (await open(companyKeys, task.content, contentContext.task(tenantId, task.ref, "content"), readContent))?.summary });
        setTasks(rows);
    }, [projectId, feature, keys, tenantId]);

    //-- changes to the company's tasks arrive as live events
    useEffect(() => {
        void load();
    }, [load]);
    useRealtime([RealtimeEventType.TASKS], () => void load());

    const opened = tasks?.find((row) => row.task.id === openId);
    if (!tasks) return <span className="help"><Tlt id="projects.tasks.loading" /></span>;
    //-- the project's features, and any a task carries that the project page hasn't caught up with yet
    const tags = [...new Set([...(features || []), ...tasks.flatMap((row) => row.task.tags || [])])];
    //-- the board shows the top-level tasks; a subtask is on its parent's card (and its own in the parent's dialog)
    const ids = new Set(tasks.map((row) => row.task.id));
    const roots = tasks.filter((row) => !row.task.parentId || !ids.has(row.task.parentId));
    const subtasksOf = (id: string) => tasks.filter((row) => row.task.parentId === id).reverse();
    //-- the tasks above one, top first (as far as this project's tasks go)
    const trailOf = (task: RuntimeTask) => {
        const trail: Row[] = [];
        for (let parent = tasks.find((row) => row.task.id === task.parentId); parent && !trail.includes(parent); parent = tasks.find((row) => row.task.id === parent?.task.parentId)) trail.unshift(parent);
        return trail;
    };
    return (
        <>
            {tags.length > 0 && (
                <div className="task-filter" role="group" aria-label={getText(<Tlt id="projects.tasks.features" />)}>
                    <span className="lbl"><Tlt id="projects.tasks.features" /></span>
                    <button type="button" className={`task-tag-chip ${!feature ? "on" : ""}`} aria-pressed={!feature} onClick={() => setFeature(undefined)}>
                        <Tlt id="projects.tasks.allFeatures" />
                    </button>
                    {tags.map((tag) => (
                        <button key={tag} type="button" className={`task-tag-chip ${feature === tag ? "on" : ""}`} aria-pressed={feature === tag} onClick={() => setFeature(feature === tag ? undefined : tag)}>
                            {tag}
                        </button>
                    ))}
                </div>
            )}
            {!roots.length && <p className="help" style={{ margin: "0 0 16px" }}><Tlt id={feature ? "projects.tasks.noneForFeature" : "projects.tasks.empty"} /></p>}
            <div className="task-board" role="list" aria-label={getText(<Tlt id="projects.tasks.board" />)}>
                {COLUMNS.map(({ status, holds }) => {
                    const all = roots.filter((row) => holds.includes(row.task.status));
                    const inColumn = status === TaskStatus.DONE && !allDone ? all.filter((row) => (row.task.doneAt ?? row.task.createdAt) >= shownAt - DONE_RECENT_MS) : all;
                    return (
                        <section key={status} role="listitem" className="task-column" aria-labelledby={`tc-${status}`}>
                            <h3 id={`tc-${status}`} style={{ margin: 0, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                <span className={`b ${STATUS_BADGE[status]}`}>
                                    <span className="d" />
                                    <Tlt id={`team.tasks.status.${status}`} />
                                </span>
                                <span className="meta">{all.length}</span>
                            </h3>
                            <ul style={{ margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                                {inColumn.map((row) => <TaskCard key={row.task.id} row={row} subtasks={subtasksOf(row.task.id)} team={team} onOpen={() => setOpenId(row.task.id)} />)}
                            </ul>
                            {inColumn.length < all.length && (
                                <button type="button" className="task-link" style={{ fontSize: 12 }} onClick={() => setAllDone(true)}>
                                    <Tlt id="projects.tasks.showAllDone" data={{ count: String(all.length) }} />
                                </button>
                            )}
                        </section>
                    );
                })}
            </div>
            {opened && keys && <TaskDialog key={opened.task.id} task={opened.task} summary={opened.summary} team={team} keys={keys} onChange={() => void load()} trail={trailOf(opened.task)} onOpenTask={setOpenId} canOpen={(id) => ids.has(id)} onClose={() => setOpenId(undefined)} />}
        </>
    );
}
