import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { type ClipboardEvent, Fragment, type KeyboardEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Fields, Icon } from "ui";

import {
    AgentApi,
    CHAT_FILE_ACCEPT,
    CHAT_FILE_MAX_BYTES,
    CHAT_REPLY_EXCERPT_MAX,
    CHAT_TEXT_MAX,
    CHAT_TYPING_TTL_MS,
    type ChatContent,
    type ChatFile,
    type ChatRef,
    contentContext,
    type EnvelopeRecipient,
    openJson,
    randomBytes,
    RealtimeEventType,
    Role,
    type RuntimeMessage,
    sealJson,
    type TeamChatMember,
    TeamChatApi,
    teamThread,
    tenantReader,
    tenantRecipient,
    tenantWriter,
    toBase64Url,
    type WebKey,
} from "common";

import { useChatPanel } from "../helpers/chat-panel";
import { encryptFile, endorsedKeys, LOAD_OLDER_PX, merged, typeOf } from "../helpers/chat-files";
import { readRefs } from "../helpers/chat-refs";
import { maskSecrets } from "../helpers/secret-marks";
import { unlockedKeys, unlockedTenantId } from "../helpers/keys";
import { notify } from "../helpers/notify";
import { useRealtime } from "../helpers/realtime";
import { type Row } from "../helpers/task-view";
import { useDispatch, useStore } from "../store";

import { type FileLink, FileView } from "./chat-common";
import { ChatTaskDialog, ReplyQuote, TaskRefView } from "./chat-refs";
import { Markdown } from "./markdown";
import { SecretText } from "./secret-text";
import { AgentAvatar } from "./team-status";

import "./team-chat.css";

//-- A project's team chat (design/focus-mode-plan.md §3): the company's people, the secretary, the PM and the engineers
//-- in one conversation. A message goes to the agents it @mentions, or else to the PM; everyone on it reads all of it.
//-- Sealed here for the agents on the chat and the company key; what the agents write is checked against their keys.

interface TeamView {
    id: string;
    createdAt: number;
    fromAgentId?: string;
    mine: boolean;
    mentions?: string[];
    text?: string;
    files?: ChatFile[];
    refs?: ChatRef[];
    unreadable?: boolean;
}

const excerptOf = (view: TeamView) => (maskSecrets(view.text || "") || (view.files || []).map((file) => file.name).join(", ")).slice(0, CHAT_REPLY_EXCERPT_MAX);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

//-- the members an @Name in the text names: longest names first, so "@Minh Anh" isn't read as "@Minh"
const mentionsIn = (text: string, members: TeamChatMember[]) => {
    let rest = text;
    const found: string[] = [];
    for (const member of [...members].sort((a, b) => b.name.length - a.name.length)) {
        const pattern = new RegExp(`(?<![\\w@])@${escape(member.name)}(?!\\w)`, "gi");
        if (pattern.test(rest)) {
            found.push(member.id);
            rest = rest.replace(pattern, " ");
        }
    }
    return found;
};

//-- the text with each @Name of a member marked
const withMentions = (text: string, members: TeamChatMember[]): ReactNode[] => {
    if (!members.length) return [text];
    const names = [...members].sort((a, b) => b.name.length - a.name.length).map((member) => escape(member.name));
    return text.split(new RegExp(`((?<![\\w@])@(?:${names.join("|")})(?!\\w))`, "gi")).map((part, index) => (index % 2 ? <span key={index} className="mention">{part}</span> : <Fragment key={index}>{part}</Fragment>));
};

//-- an agent's message is Markdown: its @Names are shown bold
const boldMentions = (text: string, members: TeamChatMember[]) => {
    if (!members.length) return text;
    const names = [...members].sort((a, b) => b.name.length - a.name.length).map((member) => escape(member.name));
    return text.replace(new RegExp(`((?<![\\w@*])@(?:${names.join("|")})(?!\\w))`, "gi"), "**$1**");
};

//-- the @word being typed just before the caret, if any
const typedMention = (text: string, caret: number) => {
    const found = text.slice(0, caret).match(/(?:^|\s)@([^\s@]{0,40})$/);
    return found ? { start: caret - found[1].length - 1, query: found[1] } : undefined;
};

const NARROW = "(max-width: 720px)";
const subscribeNarrow = (notify: () => void) => {
    const query = window.matchMedia(NARROW);
    query.addEventListener("change", notify);
    return () => query.removeEventListener("change", notify);
};

export function TeamChat({ projectId, title }: { projectId: string; title?: string }) {
    const me = useStore((store) => store.me)?.user.id;
    const dispatchUnread = useDispatch((store) => store.teamUnread);
    const { openChat } = useChatPanel();
    //-- the texts made with getText follow a language switch
    useLanguage();
    const [messages, setMessages] = useState<TeamView[]>();
    const [hasMore, setHasMore] = useState(false);
    const [loadingOlder, setLoadingOlder] = useState(false);
    const [members, setMembers] = useState<TeamChatMember[]>([]);
    const [avatars, setAvatars] = useState<ReadonlyMap<string, string>>(new Map());
    const [recipients, setRecipients] = useState<EnvelopeRecipient[]>([]);
    const [text, setText] = useState("");
    const [files, setFiles] = useState<File[]>([]);
    const [sending, setSending] = useState(false);
    const [lastTagged, setLastTagged] = useState<string>();
    const [replyTo, setReplyTo] = useState<TeamView>();
    const [openedTask, setOpenedTask] = useState<Row>();
    //-- the @word being typed, and the suggestion picked in its list
    const [mention, setMention] = useState<{ start: number; query: string; index: number }>();
    //-- the agents writing now, until when
    const [typing, setTyping] = useState<ReadonlyMap<string, number>>(new Map());
    const shown = useRef<TeamView[]>(undefined);
    const shownFor = useRef<string>(undefined);
    const keepFromBottom = useRef<number>(undefined);
    const opened = useRef(new Map<string, TeamView>());
    const log = useRef<HTMLDivElement>(null);
    const box = useRef<HTMLTextAreaElement>(null);
    const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches);
    const fileInput = useRef<HTMLInputElement>(null);
    const ready = recipients.length > 0;

    const memberOf = useMemo(() => new Map(members.map((member) => [member.id, member])), [members]);
    const pm = members.find((member) => member.role === Role.PROJECT_MANAGER);
    //-- an untagged message follows the last agent tagged on the thread (kept by the server), else the PM
    const defaultTo = (lastTagged && memberOf.get(lastTagged)) || pm;
    const fileLink = useCallback<FileLink>((file, messageId) => getAPI(TeamChatApi).fileUrl(projectId, { messageId, objectKey: file.objectKey }), [projectId]);

    useEffect(() => {
        void getAPI(AgentApi)
            .listAgents()
            .then((list) => list && setAvatars(new Map(list.agents.flatMap((agent) => (agent.avatarUrl ? [[agent.id, agent.avatarUrl] as const] : [])))));
    }, []);

    const show = useCallback(
        (views: TeamView[]) => {
            shown.current = views;
            shownFor.current = projectId;
            setMessages(views);
        },
        [projectId],
    );

    //-- one page (the newest, or the one before `before`), opened and checked here
    const fetchPage = useCallback(
        async (before?: number) => {
            const history = await getAPI(TeamChatApi).history(projectId, before ? { before } : {});
            if (!history) return undefined;
            const keys = unlockedKeys();
            const tenantId = unlockedTenantId();
            const { verifiers, recipients: agentRecipients } = await endorsedKeys(history.keys);
            //-- sealed for the agents on the chat now (a writer who left still verifies its old messages)
            const onChat = new Set(history.members.map((member) => member.id));
            const sealFor = new Set(history.keys.filter((key) => onChat.has(key.agentId)).map((key) => key.keyId));
            setRecipients(agentRecipients.filter((recipient) => sealFor.has(recipient.id)));
            setMembers(history.members);
            if (!before) setLastTagged(history.lastTaggedId);

            const open = async (message: RuntimeMessage, verify: Map<string, WebKey>): Promise<TeamView> => {
                const base = { id: message.id, createdAt: message.createdAt, ...(message.fromAgentId && { fromAgentId: message.fromAgentId }), mine: !!message.fromUserId && message.fromUserId === me, ...(message.mentionAgentIds?.length && { mentions: message.mentionAgentIds }) };
                try {
                    const content = (await openJson(message.envelope, { context: contentContext.relay(tenantId, message.threadKey, message.dedupeKey), reader: tenantReader(keys), verify: (id) => verify.get(id) })) as ChatContent;
                    return { ...base, text: typeof content.text === "string" ? content.text : "", files: Array.isArray(content.files) ? content.files : [], refs: readRefs(content.refs) };
                } catch {
                    return { ...base, unreadable: true };
                }
            };
            const views: TeamView[] = [];
            for (const message of history.messages) {
                const cached = opened.current.get(message.id);
                const view = cached && !cached.unreadable ? cached : await open(message, verifiers);
                opened.current.set(message.id, view);
                views.push(view);
            }
            return { views, hasMore: history.hasMore };
        },
        [me, projectId],
    );

    const load = useCallback(async () => {
        const page = await fetchPage();
        if (!page) return;
        const current = shownFor.current === projectId ? shown.current : undefined;
        const newest = current?.length ? current[current.length - 1].createdAt : 0;
        if (!current || (page.hasMore && page.views.length && page.views[0].createdAt > newest)) {
            show(page.views);
            setHasMore(page.hasMore);
            return;
        }
        show(merged(current, page.views));
    }, [fetchPage, projectId, show]);

    const loadOlder = useCallback(async () => {
        const oldest = shown.current?.[0];
        if (!hasMore || loadingOlder || !oldest) return;
        setLoadingOlder(true);
        try {
            const page = await fetchPage(oldest.createdAt);
            if (!page || !shown.current || shownFor.current !== projectId) return;
            const known = new Set(shown.current.map((view) => view.id));
            const older = page.views.filter((view) => !known.has(view.id));
            const element = log.current;
            if (element) keepFromBottom.current = element.scrollHeight - element.scrollTop;
            show(merged(shown.current, older));
            setHasMore(page.hasMore && older.length > 0);
        } finally {
            setLoadingOlder(false);
        }
    }, [fetchPage, hasMore, loadingOlder, projectId, show]);

    //-- (another project's chat is another TeamChat: its page keys it by project)
    useEffect(() => {
        void load();
    }, [load]);

    useRealtime([RealtimeEventType.TEAM_CHAT], (event) => {
        if (event?.projectId !== projectId) return;
        const writer = event.agentId;
        if (writer) setTyping((current) => new Map([...current].filter(([agentId]) => agentId !== writer)));
        void load();
    });
    useRealtime([RealtimeEventType.CHAT_TYPING], (event) => {
        const agentId = event?.agentId;
        if (event?.projectId !== projectId || !agentId) return;
        setTyping((current) => {
            const next = new Map(current);
            if (event.typing) next.set(agentId, Date.now() + CHAT_TYPING_TTL_MS);
            else next.delete(agentId);
            return next;
        });
    });
    //-- an agent that said it started and nothing more is taken as stopped (CHAT_TYPING_TTL_MS)
    useEffect(() => {
        if (!typing.size) return;
        const soonest = Math.min(...typing.values());
        const timer = window.setTimeout(() => setTyping((current) => new Map([...current].filter(([, until]) => until > Date.now()))), Math.max(0, soonest - Date.now()) + 50);
        return () => window.clearTimeout(timer);
    }, [typing]);

    useLayoutEffect(() => {
        const field = box.current;
        if (!field) return;
        field.style.height = "auto";
        field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
    }, [text]);
    useLayoutEffect(() => {
        const element = log.current;
        if (!element || keepFromBottom.current === undefined) return;
        element.scrollTop = element.scrollHeight - keepFromBottom.current;
        keepFromBottom.current = undefined;
    }, [messages]);

    const newestId = messages?.length ? messages[messages.length - 1].id : undefined;
    useEffect(() => {
        const element = log.current;
        if (element) element.scrollTop = element.scrollHeight;
    }, [newestId, typing.size]);

    //-- what is in view is read (the side panel's count for this project goes)
    const loaded = messages !== undefined;
    useEffect(() => {
        if (!loaded) return;
        void getAPI(TeamChatApi)
            .read(projectId)
            .then((unread) => unread && dispatchUnread(unread.projects));
    }, [newestId, projectId, dispatchUnread, loaded]);

    useEffect(() => {
        const element = log.current;
        if (element && hasMore && element.scrollHeight <= element.clientHeight) void loadOlder();
    }, [messages, hasMore, loadOlder]);

    useEffect(() => {
        if (ready && !sending) box.current?.focus();
    }, [ready, sending, projectId]);

    useEffect(() => {
        const element = box.current;
        if (!element) return;
        element.style.height = "auto";
        element.style.height = `${Math.min(element.scrollHeight + 2, 180)}px`;
    }, [text]);

    //-- going to a replied message: scrolled to and marked a moment; older pages are loaded until it is in the log
    const seeking = useRef<string>(undefined);
    const seek = useCallback(() => {
        const id = seeking.current;
        const element = log.current;
        if (!id || !element) return;
        const target = [...element.querySelectorAll<HTMLElement>("[data-message-id]")].find((item) => item.dataset.messageId === id);
        if (target) {
            seeking.current = undefined;
            element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - 12;
            target.classList.remove("chat-flash");
            void target.offsetWidth;
            target.classList.add("chat-flash");
        } else if (hasMore) void loadOlder();
        else {
            seeking.current = undefined;
            notify({ message: getText(<Tlt id="team.chat.replyGone" />), kind: "error" });
        }
    }, [hasMore, loadOlder]);
    useEffect(() => {
        if (seeking.current) seek();
    }, [messages, seek]);

    const you = getText(<Tlt id="team.chat.you" />);
    const nameOf = (view: TeamView) => (view.mine ? you : view.fromAgentId ? memberOf.get(view.fromAgentId)?.name || getText(<Tlt id="focus.chat.formerMember" />) : getText(<Tlt id="focus.chat.person" />));

    const refsOf = (refs: ChatRef[] = []) =>
        refs.map((ref) =>
            ref.kind === "task" ? (
                <TaskRefView key={`task:${ref.id}`} taskRef={ref} onOpen={setOpenedTask} />
            ) : (
                <ReplyQuote
                    key={`reply:${ref.id}`}
                    author={(() => {
                        const quoted = messages?.find((view) => view.id === ref.id);
                        return quoted ? nameOf(quoted) : "";
                    })()}
                    text={maskSecrets(ref.text)}
                    onGo={() => {
                        seeking.current = ref.id;
                        seek();
                    }}
                />
            ),
        );

    // -- writing -------------------------------------------------------------------------------------------------------

    const options = mention
        ? members
              .filter((member) => member.name.toLowerCase().includes(mention.query.toLowerCase()))
              .sort((a, b) => Number(!b.name.toLowerCase().startsWith(mention.query.toLowerCase())) - Number(!a.name.toLowerCase().startsWith(mention.query.toLowerCase())))
        : [];
    const suggesting = !!mention && options.length > 0;

    const typed = (value: string, caret: number) => {
        setText(value);
        const found = typedMention(value, caret);
        setMention(found && { ...found, index: 0 });
    };

    const pickMention = (member: TeamChatMember) => {
        if (!mention) return;
        const end = mention.start + 1 + mention.query.length;
        const inserted = `@${member.name} `;
        const next = text.slice(0, mention.start) + inserted + text.slice(end);
        setText(next);
        setMention(undefined);
        const caret = mention.start + inserted.length;
        requestAnimationFrame(() => {
            box.current?.focus();
            box.current?.setSelectionRange(caret, caret);
        });
    };

    const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (suggesting && mention) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setMention({ ...mention, index: (mention.index + step + options.length) % options.length });
                return;
            }
            if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                pickMention(options[Math.min(mention.index, options.length - 1)]);
                return;
            }
            if (event.key === "Escape") {
                event.preventDefault();
                setMention(undefined);
                return;
            }
        }
    };

    const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
        if (!event.clipboardData.files.length) return;
        event.preventDefault();
        pick(event.clipboardData.files);
    };

    const pick = (list: FileList | null) => {
        for (const file of Array.from(list || [])) {
            if (!typeOf(file)) notify({ message: getText(<Tlt id="team.chat.fileType" data={{ name: file.name }} />), kind: "error" });
            else if (file.size > CHAT_FILE_MAX_BYTES) notify({ message: getText(<Tlt id="team.chat.fileSize" data={{ name: file.name }} />), kind: "error" });
            else setFiles((current) => [...current, file]);
        }
        if (fileInput.current) fileInput.current.value = "";
    };

    const send = async () => {
        const body = text.trim().slice(0, CHAT_TEXT_MAX);
        if ((!body && !files.length) || !ready || sending) return;
        const tagged = mentionsIn(body, members);
        //-- the server routes an untagged message to the last tagged agent (or the PM); the first agent it goes to keeps its files (a project has no folder of its own)
        const holder = tagged[0] ?? defaultTo?.id;
        if (!holder) return notify({ message: getText(<Tlt id="focus.chat.noPm" />), kind: "error" });
        setSending(true);
        try {
            const keys = unlockedKeys();
            const sealed: ChatFile[] = [];
            for (const file of files) {
                const { key, nonce, body: cipher } = await encryptFile(await file.arrayBuffer());
                const upload = await getAPI(TeamChatApi).uploadFile(projectId, { size: cipher.byteLength, agentId: holder });
                if (!upload || !(await fetch(upload.url, { method: "PUT", body: cipher })).ok) throw new Error("upload");
                sealed.push({ name: file.name, type: typeOf(file) || file.type, size: file.size, objectKey: upload.objectKey, key: toBase64Url(key), nonce: toBase64Url(nonce) });
            }
            const refs: ChatRef[] = replyTo ? [{ kind: "reply_message", id: replyTo.id, text: excerptOf(replyTo), fromAgent: !!replyTo.fromAgentId }] : [];
            const dedupeKey = toBase64Url(randomBytes(16));
            const content: ChatContent = { text: body, ...(sealed.length && { files: sealed }), ...(refs.length && { refs }), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
            const envelope = await sealJson(content, {
                context: contentContext.relay(unlockedTenantId(), teamThread(projectId), dedupeKey),
                recipients: [tenantRecipient(keys), ...recipients],
                writer: tenantWriter(keys),
            });
            const sent = await getAPI(TeamChatApi).send(projectId, { dedupeKey, envelope, mentionAgentIds: tagged, ...(sealed.length && { fileKeys: sealed.map((file) => file.objectKey) }) });
            if (!sent) throw new Error("send");
            const view: TeamView = { id: sent.id, createdAt: sent.createdAt, mine: true, ...(tagged.length && { mentions: tagged }), text: body, files: sealed, refs };
            opened.current.set(sent.id, view);
            if (shownFor.current === projectId && shown.current) show(merged(shown.current, [view]));
            if (tagged.length) setLastTagged(tagged[tagged.length - 1]);
            setText("");
            setFiles([]);
            setReplyTo(undefined);
        } catch {
            notify({ message: getText(<Tlt id="focus.chat.notSent" />), kind: "error" });
        } finally {
            setSending(false);
        }
    };

    const writing = [...typing.keys()].flatMap((agentId) => memberOf.get(agentId) ?? []);

    return (
        <section className="team-chat" aria-label={getText(<Tlt id="focus.chat.label" />)}>
            {/* the project's name, and who is on its chat (each opens the direct chat with them) */}
            <header className="team-chat-head">
                <h1 className="mono">{title}</h1>
                <ul className="team-chat-members" aria-label={getText(<Tlt id="focus.chat.members" />)}>
                    {members.map((member) => (
                        <li key={member.id}>
                            <button
                                type="button"
                                title={getText(<Tlt id="focus.chat.direct" data={{ name: member.name }} />)}
                                onClick={() => openChat({ id: member.id, name: member.name, ...(avatars.get(member.id) && { avatarUrl: avatars.get(member.id) }) })}>
                                <AgentAvatar name={member.name} role={member.role} status={member.status} size={24} src={avatars.get(member.id)} />
                                <span className="who">
                                    <span className="name">{member.name}</span>
                                    <span className="role"><Tlt id={`team.role.${member.role}`} /></span>
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            </header>

            <div ref={log} role="log" aria-live="polite" className="team-chat-log" onScroll={(event) => event.currentTarget.scrollTop < LOAD_OLDER_PX && void loadOlder()}>
                {loadingOlder && <p className="meta center"><Tlt id="team.chat.loadingOlder" /></p>}
                {messages && !messages.length && <p className="meta"><Tlt id="focus.chat.empty" data={{ name: pm?.name || "" }} /></p>}
                {messages?.map((message) => {
                    const member = message.fromAgentId ? memberOf.get(message.fromAgentId) : undefined;
                    return (
                        <div key={message.id} className={`chat-message${message.mine ? " mine" : ""}`} data-message-id={message.id} data-testid="team-chat-message">
                            {!message.mine && (
                                <span className="from">
                                    {member ? <AgentAvatar name={member.name} role={member.role} status={member.status} size={28} src={avatars.get(member.id)} /> : <span className="person"><Icon name="user" size={16} /></span>}
                                </span>
                            )}
                            <div className="bubble">
                                <span className="meta head">
                                    <span className="name">{nameOf(message)}</span>
                                    {member && <span className="role"><Tlt id={`team.role.${member.role}`} /></span>}
                                    <span>· {new Date(message.createdAt).toLocaleTimeString()}</span>
                                    {!message.unreadable && (
                                        <button
                                            type="button"
                                            className="chat-reply"
                                            onClick={() => {
                                                setReplyTo(message);
                                                box.current?.focus();
                                            }}>
                                            <Tlt id="team.chat.reply" />
                                        </button>
                                    )}
                                </span>
                                {message.unreadable ? (
                                    <span className="meta"><Tlt id="team.chat.unreadable" /></span>
                                ) : (
                                    <>
                                        {refsOf(message.refs)}
                                        {message.text &&
                                            (message.fromAgentId ? (
                                                <Markdown text={boldMentions(message.text, members)} />
                                            ) : (
                                                <span className="plain"><SecretText text={message.text} plain={(part) => withMentions(part, members)} /></span>
                                            ))}
                                        {message.files?.map((file) => <FileView key={file.objectKey} file={file} messageId={message.id} link={fileLink} />)}
                                    </>
                                )}
                            </div>
                        </div>
                    );
                })}
                {writing.length > 0 && (
                    <div className="team-chat-typing" data-testid="team-chat-typing">
                        <span className="typing-bubble">
                            <span aria-hidden="true" />
                            <span aria-hidden="true" />
                            <span aria-hidden="true" />
                        </span>
                        <span className="meta"><Tlt id="focus.chat.typing" data={{ names: writing.map((member) => member.name).join(", ") }} /></span>
                    </div>
                )}
            </div>

            {!ready && messages && <p className="help"><Tlt id="focus.chat.keysNeeded" /></p>}
            <Fields busy={sending}>
                {files.length > 0 && (
                    <div className="chips">
                        {files.map((file, index) => (
                            <span key={`${file.name}-${index}`} className="chip">
                                {file.name}
                                <button type="button" className="btn ghost sm" aria-label={getText(<Tlt id="team.chat.removeFile" data={{ name: file.name }} />)} onClick={() => setFiles((current) => current.filter((_, at) => at !== index))}>×</button>
                            </span>
                        ))}
                    </div>
                )}
                {replyTo && (
                    <span className="chip replying">
                        <span aria-hidden="true">↩</span>
                        <span className="txt" title={excerptOf(replyTo)}>
                            <Tlt id="team.chat.replyingTo" data={{ name: nameOf(replyTo), text: excerptOf(replyTo) }} />
                        </span>
                        <button type="button" className="btn ghost sm" aria-label={getText(<Tlt id="team.chat.replyRemove" />)} onClick={() => setReplyTo(undefined)}>×</button>
                    </span>
                )}
                <div className="team-chat-compose">
                    {suggesting && mention && (
                        <ul id="team-chat-mentions" role="listbox" className="mentions" aria-label={getText(<Tlt id="focus.chat.mentionList" />)}>
                            {options.map((member, index) => (
                                <li
                                    key={member.id}
                                    id={`mention-${member.id}`}
                                    role="option"
                                    aria-selected={index === mention.index}
                                    className={index === mention.index ? "on" : undefined}
                                    onMouseDown={(event) => {
                                        event.preventDefault();
                                        pickMention(member);
                                    }}
                                    onMouseEnter={() => setMention({ ...mention, index })}>
                                    <AgentAvatar name={member.name} role={member.role} status={member.status} size={20} src={avatars.get(member.id)} />
                                    <span className="name">{member.name}</span>
                                    <span className="role"><Tlt id={`team.role.${member.role}`} /></span>
                                </li>
                            ))}
                        </ul>
                    )}
                    <input ref={fileInput} type="file" multiple accept={CHAT_FILE_ACCEPT} hidden onChange={(event) => pick(event.target.files)} />
                    <button className="btn secondary icon attach" type="button" onClick={() => fileInput.current?.click()} aria-label={getText(<Tlt id="team.chat.attach" />)} title={getText(<Tlt id="team.chat.attach" />)} disabled={!ready}>
                        <Icon name="attach" size={16} />
                    </button>
                    <textarea
                        ref={box}
                        className="in"
                        rows={1}
                        value={text}
                        maxLength={CHAT_TEXT_MAX}
                        disabled={!ready}
                        aria-label={getText(<Tlt id="focus.chat.placeholder" data={{ name: defaultTo?.name || "" }} />)}
                        placeholder={getText(<Tlt id={narrow ? "focus.chat.placeholderShort" : "focus.chat.placeholder"} data={{ name: defaultTo?.name || "" }} />)}
                        role="combobox"
                        aria-autocomplete="list"
                        aria-expanded={suggesting}
                        aria-controls={suggesting ? "team-chat-mentions" : undefined}
                        aria-activedescendant={suggesting && mention ? `mention-${options[Math.min(mention.index, options.length - 1)].id}` : undefined}
                        onChange={(event) => typed(event.target.value, event.target.selectionStart)}
                        onClick={(event) => typed(event.currentTarget.value, event.currentTarget.selectionStart)}
                        onKeyDown={onKey}
                        onPaste={onPaste}
                        onBlur={() => setMention(undefined)}
                    />
                    <button className="btn primary send" type="button" onClick={() => void send()} disabled={!ready || sending} aria-busy={sending} aria-label={getText(<Tlt id="team.chat.send" />)}>
                        <Icon name="arrow" size={20} />
                        <span className="label"><Tlt id="team.chat.send" /></span>
                    </button>
                </div>
            </Fields>
            {openedTask && <ChatTaskDialog key={openedTask.task.id} row={openedTask} onClose={() => setOpenedTask(undefined)} />}
        </section>
    );
}
