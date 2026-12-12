import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useState } from "react";
import { Fields } from "ui";

import { ActivityApi, AttentionAction, type AttentionItem, AttentionKind, formatAge, formatDate } from "common";

import { notify } from "../helpers/notify";
import { useChatPanel } from "../helpers/chat-panel";
import { AgentChatLink } from "./agent-chat-link";
import { MemberAvatar } from "./projects-common";

const BADGE: Record<AttentionKind, string> = {
    [AttentionKind.APPROVAL]: "act",
    [AttentionKind.QUESTION]: "wait",
    [AttentionKind.BUDGET]: "act",
    [AttentionKind.SETUP]: "off",
    [AttentionKind.HELP]: "wait",
    [AttentionKind.BILL]: "act",
};

const SYSTEM_GLYPH: Record<AttentionKind, string> = {
    [AttentionKind.APPROVAL]: "?",
    [AttentionKind.QUESTION]: "?",
    [AttentionKind.BUDGET]: "$",
    [AttentionKind.SETUP]: "!",
    [AttentionKind.HELP]: "?",
    [AttentionKind.BILL]: "₫",
};

const WEEK = 7 * 24 * 60 * 60 * 1000;

//-- "12m ago", "just now"; older than a week: the date
export const ageText = (timestamp: number) => {
    if (Date.now() - timestamp >= WEEK) return formatDate(timestamp);
    const age = formatAge(timestamp);
    return age === "now" ? getText(<Tlt id="activities.now" />) : getText(<Tlt id="activities.ago" data={{ age }} />);
};

interface Props {
    item: AttentionItem;
    //-- the agent's picture (its initial without one)
    avatarUrl?: string;
    //-- the item after the action; closed = no longer open
    onDone: (item: AttentionItem, closed: boolean) => void;
}

export function AttentionCard({ item, avatarUrl, onDone }: Props) {
    const navigator = useNavigator();
    const { openChat } = useChatPanel();
    const [asking, setAsking] = useState(false);
    const [reply, setReply] = useState("");
    //-- the action in flight: its button spins, the others wait
    const [busy, setBusy] = useState<AttentionAction>();
    const name = item.agentName || getText(<Tlt id="activities.system" />);

    const act = async (action: AttentionAction, done: string) => {
        if (busy) return;
        setBusy(action);
        try {
            const updated = await getAPI(ActivityApi).actOnAttention(item.id, { action, reply: reply.trim() || undefined });
            if (updated) {
                notify({ message: done, kind: "ok" });
                setReply("");
                setAsking(false);
                onDone(updated, action !== AttentionAction.COMMENT);
            }
        } finally {
            setBusy(undefined);
        }
    };

    const go = (path: string) => (event: React.MouseEvent) => {
        event.preventDefault();
        navigator.navigate(path);
    };

    const replyBox = (action: AttentionAction, placeholder: string, done: string) => (
        <form
            style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
            onSubmit={(event) => {
                event.preventDefault();
                reply.trim() && act(action, done);
            }}>
            <label htmlFor={`rep-${item.id}`} className="sr-only"><Tlt id="activities.replyTo" data={{ name }} /></label>
            <Fields busy={!!busy}>
                <input className="in" id={`rep-${item.id}`} value={reply} onChange={(event) => setReply(event.target.value)} placeholder={placeholder} autoFocus={asking} style={{ flex: "1 1 280px" }} />
            </Fields>
            <button className="btn secondary" type="submit" disabled={!!busy || !reply.trim()} aria-busy={busy === action}><Tlt id="activities.action.send" /></button>
            {action === AttentionAction.COMMENT && (
                <button className="btn ghost" type="button" onClick={() => setAsking(false)}><Tlt id="activities.action.cancel" /></button>
            )}
        </form>
    );

    const meta = [
        item.agentName || getText(<Tlt id="activities.system" />),
        item.agentRole && getText(<Tlt id={`activities.role.${item.agentRole}`} />),
        item.projectName,
        ageText(item.createdAt),
    ].filter(Boolean);

    const budgetPath = item.projectId ? `/projects/${item.projectId}` : "/company/settings?sec=ai";
    const fixPath = item.agentId ? `/team/${item.agentId}` : "/company/settings";
    //-- what the agent needs and the answer are in its chat, sealed: the item only opens it
    const openAgentChat = () => item.agentId && openChat({ id: item.agentId, name: item.agentName || getText(<Tlt id="activities.system" />), ...(avatarUrl && { avatarUrl }) });

    return (
        <article className="item" aria-label={`${getText(<Tlt id={`activities.kind.${item.kind}`} />)}: ${item.title}`}>
            {item.agentId && item.agentName ? (
                <AgentChatLink agent={{ id: item.agentId, name: item.agentName, ...(avatarUrl && { avatarUrl }) }}>
                    <MemberAvatar agent={{ name: item.agentName, ...(avatarUrl && { avatarUrl }) }} />
                </AgentChatLink>
            ) : item.agentName ? (
                <span aria-hidden="true">
                    <MemberAvatar agent={{ name: item.agentName, ...(avatarUrl && { avatarUrl }) }} />
                </span>
            ) : (
                <span className="av sys" aria-hidden="true">{SYSTEM_GLYPH[item.kind]}</span>
            )}
            <div style={{ flex: "1 1 360px", display: "flex", flexDirection: "column", gap: item.kind === AttentionKind.QUESTION ? 8 : 6 }}>
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                    <span className={`b ${BADGE[item.kind]}`}><span className="d" /><Tlt id={`activities.kind.${item.kind}`} /></span>
                    <span style={{ fontWeight: 600 }}>{item.title}</span>
                </div>
                {item.body && <span style={{ fontSize: 13, color: "var(--ink-muted)", whiteSpace: "pre-wrap" }}>{item.body}</span>}
                {item.reply && <span className="mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}><Tlt id="activities.yourReply" data={{ reply: item.reply }} /></span>}
                {item.kind === AttentionKind.QUESTION &&
                    replyBox(
                        AttentionAction.ANSWER,
                        getText(<Tlt id="activities.replyPlaceholder" data={{ name }} />),
                        getText(<Tlt id="activities.done.answered" data={{ name }} />),
                    )}
                {item.kind === AttentionKind.APPROVAL &&
                    asking &&
                    replyBox(
                        AttentionAction.COMMENT,
                        getText(<Tlt id="activities.askPlaceholder" data={{ name }} />),
                        getText(<Tlt id="activities.done.asked" data={{ name }} />),
                    )}
                <span className="meta">{meta.join(" · ")}</span>
            </div>
            {item.kind === AttentionKind.APPROVAL && (
                <div style={{ display: "flex", gap: 8, alignSelf: "center" }}>
                    {!asking && <button className="btn ghost" type="button" onClick={() => setAsking(true)}><Tlt id="activities.action.ask" /></button>}
                    <button className="btn secondary" type="button" disabled={!!busy} aria-busy={busy === AttentionAction.REJECT} onClick={() => act(AttentionAction.REJECT, getText(<Tlt id="activities.done.rejected" data={{ title: item.title }} />))}>
                        <Tlt id="activities.action.reject" />
                    </button>
                    <button className="btn primary" type="button" disabled={!!busy} aria-busy={busy === AttentionAction.APPROVE} onClick={() => act(AttentionAction.APPROVE, getText(<Tlt id="activities.done.approved" data={{ title: item.title }} />))}>
                        <Tlt id="activities.action.approve" />
                    </button>
                </div>
            )}
            {item.kind === AttentionKind.BUDGET && (
                <div style={{ display: "flex", gap: 8, alignSelf: "center" }}>
                    <button className="btn ghost" type="button" disabled={!!busy} aria-busy={busy === AttentionAction.DISMISS} onClick={() => act(AttentionAction.DISMISS, getText(<Tlt id="activities.done.dismissed" />))}>
                        <Tlt id="activities.action.dismiss" />
                    </button>
                    <a className="btn secondary" href={budgetPath} onClick={go(budgetPath)}><Tlt id="activities.action.raise" /></a>
                </div>
            )}
            {item.kind === AttentionKind.HELP && item.agentId && (
                <div style={{ display: "flex", gap: 8, alignSelf: "center" }}>
                    <button className="btn ghost" type="button" disabled={!!busy} aria-busy={busy === AttentionAction.DISMISS} onClick={() => act(AttentionAction.DISMISS, getText(<Tlt id="activities.done.dismissed" />))}>
                        <Tlt id="activities.action.dismiss" />
                    </button>
                    <button className="btn primary" type="button" onClick={openAgentChat}><Tlt id="activities.action.openChat" /></button>
                </div>
            )}
            {item.kind === AttentionKind.BILL && (
                <div style={{ display: "flex", gap: 8, alignSelf: "center" }}>
                    <a className="btn primary" href="/billing" onClick={go("/billing")}><Tlt id="activities.action.openBill" /></a>
                </div>
            )}
            {item.kind === AttentionKind.SETUP && (
                <div style={{ display: "flex", gap: 8, alignSelf: "center" }}>
                    <a className="btn secondary" href={fixPath} onClick={go(fixPath)}><Tlt id="activities.action.fix" /></a>
                </div>
            )}
        </article>
    );
}
