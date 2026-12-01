import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useCallback, useEffect, useState } from "react";

import {
    AgentApi,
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
    Role,
    type RuntimeTask,
    type RuntimeTaskEvent,
    sealJson,
    TaskApi,
    type TaskContent,
    TaskEventType,
    type TaskFileRef,
    tenantReader,
    tenantRecipient,
    tenantWriter,
    toBase64Url,
} from "common";

import { type CompanyKeys, loadCompanyKeys } from "../helpers/agent-keys";
import { unlockedKeys, unlockedTenantId } from "../helpers/keys";
import { notify } from "../helpers/notify";
import { Markdown } from "./markdown";

//-- An agent's tasks (design/task-loop-plan.md §9): what it holds and what it gave, each opened in the browser with the
//-- company key; the owner gives work to the secretary or a PM and reviews what comes back.

const POLL_MS = 5000;
const newRef = () => toBase64Url(randomBytes(16)).slice(0, 22);
const day = (at?: number) => (at ? new Date(at).toLocaleDateString() : "—");

interface TeamRef {
    id: string;
    name: string;
    role: Role;
}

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

function GiveTask({ agent, secretary, keys, onDone }: { agent: TeamRef; secretary?: TeamRef; keys: CompanyKeys; onDone: () => void }) {
    const [summary, setSummary] = useState("");
    const [outcome, setOutcome] = useState("");
    const [deadline, setDeadline] = useState("");
    const [share, setShare] = useState(true);
    const [busy, setBusy] = useState(false);
    const recipients = keys.recipientsOf([agent.id]);

    const give = async () => {
        const checked = checkTaskContent({ summary, outcome: outcome.split("\n") });
        if ("error" in checked) return notify({ message: getText(<Tlt id="team.tasks.give.invalid" />), kind: "error" });
        setBusy(true);
        try {
            const ref = newRef();
            const readers = [agent.id, ...(agent.role === Role.PROJECT_MANAGER && share && secretary ? [secretary.id] : [])];
            const content = await sealFor(keys, checked.content, contentContext.task(unlockedTenantId(), ref, "content"), readers);
            const due = deadline ? new Date(`${deadline}T17:00:00`).getTime() : undefined;
            if (await getAPI(TaskApi).give({ ref, ownerAgentId: agent.id, content, ...(due && { deadline: due }) })) {
                notify({ message: getText(<Tlt id="team.tasks.give.sent" data={{ name: agent.name }} />), kind: "ok" });
                setSummary("");
                setOutcome("");
                setDeadline("");
                onDone();
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="card" aria-labelledby="give-h" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h2 id="give-h" className="lbl" style={{ margin: 0 }}><Tlt id="team.tasks.give.title" data={{ name: agent.name }} /></h2>
            <label className="help" htmlFor="gt-summary"><Tlt id="team.tasks.give.summary" /></label>
            <input id="gt-summary" className="in" value={summary} maxLength={300} onChange={(event) => setSummary(event.target.value)} />
            <label className="help" htmlFor="gt-outcome"><Tlt id="team.tasks.give.outcome" /></label>
            <textarea id="gt-outcome" className="in" value={outcome} rows={4} onChange={(event) => setOutcome(event.target.value)} style={{ padding: "10px 12px", resize: "vertical", height: "auto" }} />
            <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                <label className="help" htmlFor="gt-deadline"><Tlt id="team.tasks.give.deadline" /></label>
                <input id="gt-deadline" className="in" type="date" value={deadline} onChange={(event) => setDeadline(event.target.value)} style={{ width: 180 }} />
                {agent.role === Role.PROJECT_MANAGER && secretary && (
                    <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input type="checkbox" className="cb" checked={share} onChange={(event) => setShare(event.target.checked)} />
                        <span className="help"><Tlt id="team.tasks.give.share" data={{ name: secretary.name }} /></span>
                    </label>
                )}
            </div>
            {!recipients.length && <span className="help"><Tlt id="team.tasks.give.keyNeeded" data={{ name: agent.name }} /></span>}
            <div>
                <button className="btn primary" type="button" onClick={give} disabled={busy || !recipients.length || !summary.trim() || !outcome.trim()}><Tlt id="team.tasks.give.submit" /></button>
            </div>
        </section>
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

function TaskRow({ task, summary, team, keys, onChange }: { task: RuntimeTask; summary?: string; team: TeamRef[]; keys: CompanyKeys; onChange: () => void }) {
    const [expanded, setExpanded] = useState(false);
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
        if (expanded) void load();
    }, [expanded, load, task.status]);

    const reviewable = task.status === "REVIEW" && !!task.createdByUserId && !!opened?.content;
    return (
        <li data-testid="task-row" style={{ borderBottom: "1px solid var(--line-100)", padding: "10px 24px", listStyle: "none" }}>
            <button type="button" className="btn ghost" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} style={{ width: "100%", justifyContent: "space-between", display: "flex", gap: 12, textAlign: "left", height: "auto", padding: "4px 0" }}>
                <span style={{ display: "flex", gap: 8, alignItems: "center", minWidth: 0 }}>
                    <span className="chip">{getText(<Tlt id={`team.tasks.level.${task.level || task.kind}`} />)}</span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{summary || getText(<Tlt id="team.tasks.unreadable" />)}</span>
                </span>
                <span className="meta" style={{ whiteSpace: "nowrap" }}>
                    {name(task.createdByAgentId)} → {name(task.ownerAgentId)} · <Tlt id={`team.tasks.status.${task.status}`} />
                    {task.reopens > 0 && <> · <Tlt id="team.tasks.reopens" data={{ count: String(task.reopens) }} /></>}
                </span>
            </button>
            {expanded && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "8px 0" }}>
                    <span className="meta"><Tlt id="team.tasks.dates" data={{ deadline: day(task.deadline), estimate: day(task.estimate), created: day(task.createdAt) }} /></span>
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
                                    <li key={child.id}>{childSummary || "—"} <span className="meta">({name(child.ownerAgentId)} · {getText(<Tlt id={`team.tasks.status.${child.status}`} />)})</span></li>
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
                </div>
            )}
        </li>
    );
}

export function AgentTasks({ agentId, agentName, agentRole }: { agentId: string; agentName: string; agentRole: Role }) {
    const [tasks, setTasks] = useState<{ task: RuntimeTask; summary?: string }[]>();
    const [team, setTeam] = useState<TeamRef[]>([]);
    const [keys, setKeys] = useState<CompanyKeys>();
    const tenantId = unlockedTenantId();

    const load = useCallback(async () => {
        const [list, members, companyKeys] = await Promise.all([getAPI(TaskApi).ofAgent(agentId), getAPI(AgentApi).listAgents(), keys ? Promise.resolve(keys) : loadCompanyKeys()]);
        if (!keys) setKeys(companyKeys);
        if (members) setTeam(members.agents.map((agent) => ({ id: agent.id, name: agent.name, role: agent.role })));
        if (!list) return;
        const rows = [];
        for (const task of list.tasks) rows.push({ task, summary: (await open(companyKeys, task.content, contentContext.task(tenantId, task.ref, "content"), readContent))?.summary });
        setTasks(rows);
    }, [agentId, keys, tenantId]);

    useEffect(() => {
        void load();
        const timer = setInterval(() => void load(), POLL_MS);
        return () => clearInterval(timer);
    }, [load]);

    const agent = { id: agentId, name: agentName, role: agentRole };
    const secretary = team.find((member) => member.role === Role.SECRETARY);
    const canGive = agentRole === Role.SECRETARY || agentRole === Role.PROJECT_MANAGER;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {canGive && keys && <GiveTask agent={agent} secretary={secretary} keys={keys} onDone={() => void load()} />}
            {agentRole === Role.ENGINEER && <span className="help"><Tlt id="team.tasks.give.engineer" data={{ name: agentName }} /></span>}
            <section className="card" aria-labelledby="t-h" style={{ padding: "8px 0 0" }}>
                <h2 id="t-h" className="lbl" style={{ margin: 0, padding: "12px 24px" }}><Tlt id="team.tasks.title" data={{ count: String(tasks?.length ?? 0) }} /></h2>
                {tasks && !tasks.length && <div style={{ padding: "8px 24px 24px" }}><span className="help"><Tlt id="team.tasks.empty" data={{ name: agentName }} /></span></div>}
                <ul style={{ margin: 0, padding: 0 }}>
                    {keys && tasks?.map(({ task, summary }) => <TaskRow key={task.id} task={task} summary={summary} team={team} keys={keys} onChange={() => void load()} />)}
                </ul>
            </section>
        </div>
    );
}
