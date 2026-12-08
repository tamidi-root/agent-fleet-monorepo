import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { AgentApi, type ChatRef, contentContext, TaskApi } from "common";

import { type CompanyKeys, loadCompanyKeys } from "../helpers/agent-keys";
import { unlockedTenantId } from "../helpers/keys";
import { open, readContent, type Row, type TeamRef } from "../helpers/task-view";
import { TaskDialog } from "./project-tasks";

import "../pages/projects.css";
import "./project-tasks.css";

//-- What a chat message refers to, each kind shown its own way: a task as it is now (opens it), a replied message as a
//-- quote (goes to it).

export type TaskChatRef = Extract<ChatRef, { kind: "task" }>;
export type ReplyChatRef = Extract<ChatRef, { kind: "reply_message" }>;

//-- a task by id, opened with the company key; read again after a while (its status moves), shared by every chip of it
const READ_FOR_MS = 30_000;
const read = new Map<string, { at: number; row: Promise<Row | undefined> }>();
const readTask = (id: string, fresh = false) => {
    const key = `${unlockedTenantId()}:${id}`;
    const kept = read.get(key);
    if (kept && !fresh && Date.now() - kept.at < READ_FOR_MS) return kept.row;
    const row = (async () => {
        const detail = await getAPI(TaskApi).detail(id);
        if (!detail) return undefined;
        const keys = await loadCompanyKeys();
        return { task: detail.task, summary: (await open(keys, detail.task.content, contentContext.task(unlockedTenantId(), detail.task.ref, "content"), readContent))?.summary };
    })().catch(() => undefined);
    read.set(key, { at: Date.now(), row });
    return row;
};

//-- the task as it is now: its summary and status; the summary kept with the message while it can't be read
export function TaskRefView({ taskRef, onOpen }: { taskRef: TaskChatRef; onOpen: (row: Row) => void }) {
    //-- undefined while it loads, null when it can't be read
    const [row, setRow] = useState<Row | null>();
    useEffect(() => {
        let current = true;
        void readTask(taskRef.id).then((found) => current && setRow(found || null));
        return () => {
            current = false;
        };
    }, [taskRef.id]);
    const summary = row?.summary || taskRef.summary || getText(<Tlt id="team.tasks.unreadable" />);
    return (
        <button type="button" className="chat-ref" disabled={!row} onClick={() => row && onOpen(row)} title={summary} data-testid="chat-ref-task">
            <span aria-hidden="true">↳</span>
            <span className="chat-ref-text"><Tlt id={taskRef.review ? "team.chat.taskReview" : "team.chat.taskAbout"} data={{ summary }} /></span>
            {row && <span className="chat-ref-status"><Tlt id={`team.tasks.status.${row.task.status}`} /></span>}
        </button>
    );
}

//-- the replied message, a few words of it: clicking goes to it in the chat
export function ReplyQuote({ author, text, onGo }: { author: string; text: string; onGo?: () => void }) {
    return (
        <button type="button" className="chat-quote" onClick={onGo} disabled={!onGo} data-testid="chat-ref-reply">
            <span className="chat-quote-author">{author}</span>
            <span className="chat-quote-text">{text}</span>
        </button>
    );
}

//-- a task opened from the chat: the board's dialog, over the page (the panel is moved by a transform, so the dialog
//-- leaves it); a task linked from it opens in its place
export function ChatTaskDialog({ row, onClose }: { row: Row; onClose: () => void }) {
    const [shown, setShown] = useState(row);
    const [team, setTeam] = useState<TeamRef[]>([]);
    const [keys, setKeys] = useState<CompanyKeys>();
    useEffect(() => {
        void getAPI(AgentApi).listAgents().then((list) => list && setTeam(list.agents));
        void loadCompanyKeys().then(setKeys);
    }, []);
    const show = (id: string) => void readTask(id, true).then((found) => found && setShown(found));
    if (!keys) return null;
    return createPortal(
        <div className="pg-projects">
            <TaskDialog key={shown.task.id} task={shown.task} summary={shown.summary} team={team} keys={keys} trail={[]} onChange={() => show(shown.task.id)} onOpenTask={show} canOpen={() => true} onClose={onClose} />
        </div>,
        document.body,
    );
}
