import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useCallback, useEffect, useState } from "react";

import {
    checkTaskContent,
    contentContext,
    CRITERION_MET,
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
import { useRealtime } from "../helpers/realtime";
import { Icon } from "ui";

import { Markdown } from "./markdown";
import { MemberAvatar, ProjectsDialog } from "./projects-common";

import "./project-tasks.css";

//-- A project's tasks as a board (design/task-loop-plan.md §9): a column per status, a compact card per task, and the
//-- task opened in a dialog, its content decrypted in the browser with the company key. The owner reviews from there.

const newRef = () => toBase64Url(randomBytes(16)).slice(0, 22);
const day = (at?: number) => (at ? new Date(at).toLocaleDateString() : "—");

interface TeamRef {
    id: string;
    name: string;
    avatarUrl?: string;
}

//-- the board's columns, in the order work moves
const COLUMNS = Object.values(TaskStatus);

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

//-- evidence per criterion, with its proof: the captured command and output, a screenshot, a file
function EvidenceList({ taskId, items }: { taskId: string; items: EvidenceItem[] }) {
    return (
        <ul style={{ margin: "4px 0", paddingLeft: 20 }}>
            {items.map((item, index) => (
                <li key={index} style={{ marginBottom: 4 }}>
                    <strong>{item.criterion + 1}.</strong> {item.evidence}
                    {item.call && (
                        <details>
                            <summary className="mono" style={{ cursor: "pointer", fontSize: 12 }}>
                                <Tlt id={item.call.failed ? "team.tasks.evidence.callFailed" : "team.tasks.evidence.call"} data={{ tool: item.call.tool, input: item.call.input.slice(0, 160) }} />
                            </summary>
                            <pre className="code" style={{ maxHeight: 240, overflow: "auto", fontSize: 12 }}>{item.call.output}</pre>
                        </details>
                    )}
                    {item.screenshot && <Screenshot taskId={taskId} file={item.screenshot} />}
                    {item.file && <span className="meta"> · <Tlt id="team.tasks.evidence.file" data={{ name: item.file }} /></span>}
                </li>
            ))}
        </ul>
    );
}

interface Opened {
    content?: TaskContent;
    events: { event: RuntimeTaskEvent; handIn?: HandInContent; review?: ReviewContent }[];
    children: { task: RuntimeTask; summary?: string }[];
}

function ReviewForm({ task, content, keys, onDone }: { task: RuntimeTask; content: TaskContent; keys: CompanyKeys; onDone: () => void }) {
    const [marks, setMarks] = useState<CriterionMet[]>(content.outcome.map(() => "yes"));
    const [notes, setNotes] = useState<string[]>(content.outcome.map(() => ""));
    const [feedback, setFeedback] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async (verdict: ReviewVerdict) => {
        if (!feedback.trim()) return notify({ message: getText(<Tlt id="team.tasks.review.feedbackNeeded" />), kind: "error" });
        if (verdict !== ReviewVerdict.REOPEN && marks.includes("no")) return notify({ message: getText(<Tlt id="team.tasks.review.notMet" />), kind: "error" });
        setBusy(true);
        try {
            const ref = newRef();
            const record: ReviewContent = { criteria: marks.map((met, criterion) => ({ criterion, met, ...(notes[criterion].trim() && { note: notes[criterion].trim() }) })), feedback: feedback.trim() };
            const envelope = await sealFor(keys, record, contentContext.taskEvent(unlockedTenantId(), task.ref, ref), task.ownerAgentId ? [task.ownerAgentId] : []);
            if (await getAPI(TaskApi).review(task.id, { review: { ref, verdict, envelope } })) onDone();
        } finally {
            setBusy(false);
        }
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: "1px solid var(--line-100)", paddingTop: 12 }}>
            <strong><Tlt id="team.tasks.review.title" /></strong>
            {content.outcome.map((criterion, index) => (
                <div key={index} style={{ display: "grid", gridTemplateColumns: "1fr 140px 1fr", gap: 8, alignItems: "center" }}>
                    <span style={{ fontSize: 13 }}>{criterion}</span>
                    <select className="in" aria-label={getText(<Tlt id="team.tasks.review.met" data={{ n: String(index + 1) }} />)} value={marks[index]} onChange={(event) => setMarks((current) => current.map((mark, at) => (at === index ? CRITERION_MET.find((item) => item === event.target.value) || mark : mark)))}>
                        {CRITERION_MET.map((item) => <option key={item} value={item}>{getText(<Tlt id={`team.tasks.met.${item}`} />)}</option>)}
                    </select>
                    <input className="in" aria-label={getText(<Tlt id="team.tasks.review.note" data={{ n: String(index + 1) }} />)} value={notes[index]} onChange={(event) => setNotes((current) => current.map((note, at) => (at === index ? event.target.value : note)))} />
                </div>
            ))}
            <label className="help" htmlFor={`rv-${task.id}`}><Tlt id="team.tasks.review.feedback" /></label>
            <textarea id={`rv-${task.id}`} className="in" rows={3} value={feedback} onChange={(event) => setFeedback(event.target.value)} style={{ padding: "10px 12px", height: "auto" }} />
            <div style={{ display: "flex", gap: 8 }}>
                <button className="btn primary" type="button" disabled={busy} onClick={() => submit(ReviewVerdict.ACCEPT)}><Tlt id="team.tasks.review.accept" /></button>
                <button className="btn ghost" type="button" disabled={busy} onClick={() => submit(ReviewVerdict.ACCEPT_WITH_FOLLOWUPS)}><Tlt id="team.tasks.review.followups" /></button>
                <button className="btn ghost" type="button" disabled={busy} onClick={() => submit(ReviewVerdict.REOPEN)}><Tlt id="team.tasks.review.reopen" /></button>
            </div>
        </div>
    );
}

function TaskDialog({ task, summary, team, keys, onChange, onOpenTask, canOpen, onClose }: { task: RuntimeTask; summary?: string; team: TeamRef[]; keys: CompanyKeys; onChange: () => void; onOpenTask: (id: string) => void; canOpen: (id: string) => boolean; onClose: () => void }) {
    const [opened, setOpened] = useState<Opened>();
    const name = (id?: string) => (id ? team.find((member) => member.id === id)?.name || "?" : getText(<Tlt id="team.tasks.owner" />));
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

    const reviewable = task.status === TaskStatus.REVIEW && !!task.createdByUserId && !!opened?.content;
    return (
        <ProjectsDialog labelledBy="td-h" width={760} onClose={onClose}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
                    <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <span className="b idle"><Tlt id={`team.tasks.level.${task.level || task.kind}`} /></span>
                        <span className={`b ${task.status === TaskStatus.BLOCKED || task.status === TaskStatus.FAILED ? "off" : task.status === TaskStatus.DONE ? "okb" : "idle"}`}>
                            <Tlt id={`team.tasks.status.${task.status}`} />
                        </span>
                    </span>
                    <h2 id="td-h" className="mono" style={{ margin: 0, fontSize: 18, lineHeight: "26px", fontWeight: 500 }}>{summary || getText(<Tlt id="team.tasks.unreadable" />)}</h2>
                    <span className="meta">
                        {name(task.createdByAgentId)} → {name(task.ownerAgentId)}
                        {task.reopens > 0 && <> · <Tlt id="team.tasks.reopens" data={{ count: String(task.reopens) }} /></>}
                        {" · "}
                        <Tlt id="team.tasks.dates" data={{ deadline: day(task.deadline), estimate: day(task.estimate), created: day(task.createdAt) }} />
                    </span>
                </div>
                <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.tasks.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>
                    <Icon name="close" size={16} />
                </button>
            </div>
            {!opened && <span className="help"><Tlt id="projects.tasks.loading" /></span>}
            {opened?.content && (
                <div>
                    <strong><Tlt id="team.tasks.outcome" /></strong>
                    <ol style={{ margin: "4px 0", paddingLeft: 20 }}>{opened.content.outcome.map((item, index) => <li key={index}>{item}</li>)}</ol>
                    {opened.content.context && <span className="help">{opened.content.context}</span>}
                </div>
            )}
            {!!opened?.children.length && (
                <div>
                    <strong><Tlt id="team.tasks.children" /></strong>
                    <ul style={{ margin: "4px 0", paddingLeft: 20 }}>
                        {opened.children.map(({ task: child, summary: childSummary }) => (
                            <li key={child.id}>
                                {canOpen(child.id) ? (
                                    <button type="button" className="task-link" onClick={() => onOpenTask(child.id)}>{childSummary || "—"}</button>
                                ) : (
                                    childSummary || "—"
                                )}{" "}
                                <span className="meta">({name(child.ownerAgentId)} · {getText(<Tlt id={`team.tasks.status.${child.status}`} />)})</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {opened?.events.map(({ event, handIn, review }) => (
                <div key={event.id} data-testid="task-event" style={{ borderLeft: "2px solid var(--line-200)", paddingLeft: 10 }}>
                    <span className="meta">
                        <Tlt id={`team.tasks.event.${event.type}`} data={{ name: name(event.byAgentId) }} /> · {new Date(event.createdAt).toLocaleString()}
                        {event.verdict && <> · <strong><Tlt id={`team.tasks.verdict.${event.verdict}`} /></strong></>}
                        {event.estimate && <> · {day(event.estimate)}</>}
                    </span>
                    {handIn && (
                        <>
                            <EvidenceList taskId={task.id} items={handIn.evidence} />
                            {handIn.deployedUrl && (
                                <span className="meta">
                                    <Tlt id="team.tasks.deployed" />{" "}
                                    <a href={handIn.deployedUrl} target="_blank" rel="noreferrer noopener">{handIn.deployedUrl}</a>
                                </span>
                            )}
                            {handIn.sources?.map((source) => (
                                <details key={source.taskId}>
                                    <summary className="meta" style={{ cursor: "pointer" }}><Tlt id="team.tasks.sources" data={{ name: source.by, summary: source.summary }} /></summary>
                                    <EvidenceList taskId={source.taskId} items={source.evidence} />
                                </details>
                            ))}
                            {handIn.deliverables?.map((file) => (
                                <details key={file.name}>
                                    <summary className="mono" style={{ cursor: "pointer", fontSize: 12 }}>{file.name}</summary>
                                    {file.name.endsWith(".md") ? <Markdown text={file.content} /> : <pre className="code" style={{ maxHeight: 320, overflow: "auto", fontSize: 12 }}>{file.content}</pre>}
                                </details>
                            ))}
                        </>
                    )}
                    {review && (
                        <>
                            <span className="meta">{review.smokeTested ? <Tlt id="team.tasks.review.smokeTested" data={{ url: review.smokeTested }} /> : <Tlt id="team.tasks.review.fromEvidence" />}</span>
                            <ul style={{ margin: "4px 0", paddingLeft: 20 }}>{review.criteria.map((item) => <li key={item.criterion}>{item.criterion + 1}. {getText(<Tlt id={`team.tasks.met.${item.met}`} />)}{item.note && ` — ${item.note}`}</li>)}</ul>
                            <Markdown text={review.feedback} />
                        </>
                    )}
                </div>
            ))}
            {reviewable && opened?.content && (
                <ReviewForm
                    task={task}
                    content={opened.content}
                    keys={keys}
                    onDone={() => {
                        onChange();
                        void load();
                    }}
                />
            )}
        </ProjectsDialog>
    );
}

type Row = { task: RuntimeTask; summary?: string };

//-- the agent a task is with, or the owner (a question to them)
const holder = (task: RuntimeTask, team: TeamRef[]) => {
    const agent = task.ownerAgentId ? team.find((member) => member.id === task.ownerAgentId) : undefined;
    return { name: agent?.name || getText(<Tlt id={task.ownerAgentId ? "projects.tasks.unknownAgent" : "team.tasks.owner"} />), ...(agent?.avatarUrl && { avatarUrl: agent.avatarUrl }) };
};

//-- a compact card: who holds it and what it is, with its subtasks (who holds each, and where it is)
function TaskCard({ row, subtasks, team, onOpen }: { row: Row; subtasks: Row[]; team: TeamRef[]; onOpen: () => void }) {
    const owner = holder(row.task, team);
    return (
        <li style={{ listStyle: "none" }}>
            <button type="button" className="task-card" onClick={onOpen} aria-haspopup="dialog">
                <span className="task-card-head">
                    <span title={owner.name}>
                        <MemberAvatar agent={owner} style={{ width: 22, height: 22, fontSize: 10 }} />
                    </span>
                    <span className="task-card-title">{row.summary || getText(<Tlt id="team.tasks.unreadable" />)}</span>
                </span>
                {!!subtasks.length && (
                    <span className="task-card-subs">
                        {subtasks.map((sub) => {
                            const who = holder(sub.task, team);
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

export function ProjectTasks({ projectId, team }: { projectId: string; team: TeamRef[] }) {
    const [tasks, setTasks] = useState<Row[]>();
    const [keys, setKeys] = useState<CompanyKeys>();
    const [openId, setOpenId] = useState<string>();
    const tenantId = unlockedTenantId();

    const load = useCallback(async () => {
        const [list, companyKeys] = await Promise.all([getAPI(TaskApi).ofProject(projectId), keys ? Promise.resolve(keys) : loadCompanyKeys()]);
        if (!keys) setKeys(companyKeys);
        if (!list) return;
        const rows = [];
        for (const task of list.tasks) rows.push({ task, summary: (await open(companyKeys, task.content, contentContext.task(tenantId, task.ref, "content"), readContent))?.summary });
        setTasks(rows);
    }, [projectId, keys, tenantId]);

    //-- changes to the company's tasks arrive as live events
    useEffect(() => {
        void load();
    }, [load]);
    useRealtime([RealtimeEventType.TASKS], () => void load());

    const opened = tasks?.find((row) => row.task.id === openId);
    if (!tasks) return <span className="help"><Tlt id="projects.tasks.loading" /></span>;
    //-- the board shows the top-level tasks; a subtask is on its parent's card (and its own in the parent's dialog)
    const ids = new Set(tasks.map((row) => row.task.id));
    const roots = tasks.filter((row) => !row.task.parentId || !ids.has(row.task.parentId));
    const subtasksOf = (id: string) => tasks.filter((row) => row.task.parentId === id).reverse();
    return (
        <>
            {!roots.length && <p className="help" style={{ marginTop: 0 }}><Tlt id="projects.tasks.empty" /></p>}
            <div className="task-board" role="list" aria-label={getText(<Tlt id="projects.tasks.board" />)}>
                {COLUMNS.map((status) => {
                    const inColumn = roots.filter((row) => row.task.status === status);
                    return (
                        <section key={status} role="listitem" className="task-column" aria-labelledby={`tc-${status}`}>
                            <h3 id={`tc-${status}`} className="lbl" style={{ margin: 0, display: "flex", justifyContent: "space-between" }}>
                                <Tlt id={`team.tasks.status.${status}`} />
                                <span>{inColumn.length}</span>
                            </h3>
                            <ul style={{ margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                                {inColumn.map((row) => <TaskCard key={row.task.id} row={row} subtasks={subtasksOf(row.task.id)} team={team} onOpen={() => setOpenId(row.task.id)} />)}
                            </ul>
                        </section>
                    );
                })}
            </div>
            {opened && keys && <TaskDialog key={opened.task.id} task={opened.task} summary={opened.summary} team={team} keys={keys} onChange={() => void load()} onOpenTask={setOpenId} canOpen={(id) => ids.has(id)} onClose={() => setOpenId(undefined)} />}
        </>
    );
}
