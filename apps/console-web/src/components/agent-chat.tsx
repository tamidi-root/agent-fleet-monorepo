import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { Fields, Icon } from "ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
    agentKeyClaim,
    CHAT_FILE_ACCEPT,
    CHAT_FILE_MAX_BYTES,
    CHAT_FILE_TYPES,
    CHAT_REPLY_EXCERPT_MAX,
    CHAT_TEXT_MAX,
    ChatApi,
    type ChatContent,
    type BrowserSessionOffer,
    type ChatFile,
    type ChatRef,
    contentContext,
    type EnvelopeRecipient,
    fromBase64Url,
    openJson,
    randomBytes,
    RealtimeEventType,
    CHAT_TYPING_TTL_MS,
    type RuntimeMessage,
    sealJson,
    tenantReader,
    tenantRecipient,
    tenantWriter,
    toBase64Url,
    verifyAgentKeyEndorsement,
    type WebKey,
} from "common";

import { unlockedKeys, unlockedTenantId } from "../helpers/keys";
import { useRealtime } from "../helpers/realtime";
import { type ChatTaskRef } from "../helpers/chat-panel";
import { readRefs } from "../helpers/chat-refs";
import { notify } from "../helpers/notify";
import { type Row } from "../helpers/task-view";
import { BrowserViewer } from "./browser-viewer";
import { ChatTaskDialog, ReplyQuote, TaskRefView } from "./chat-refs";
import { Markdown } from "./markdown";

//-- Chat with an agent (design/agent-runtime-plan.md §9). Everything is sealed here: messages for the agent's endorsed
//-- keys and the company key, files with a key of their own that travels inside the message. The agent's replies are
//-- checked against its endorsed key before they are shown.

//-- the chat never gets shorter than this (a very small window scrolls the page instead)

interface ChatView {
    id: string;
    mine: boolean;
    createdAt: number;
    text?: string;
    files?: ChatFile[];
    browserSession?: BrowserSessionOffer & { over: boolean };
    refs?: ChatRef[];
    unreadable?: boolean;
}

//-- a few words of a message, for a reply to it: its text, or else its files' names
const excerptOf = (view: ChatView) => (view.text || (view.files || []).map((file) => file.name).join(", ")).slice(0, CHAT_REPLY_EXCERPT_MAX);

//-- the browser's type, or the extension's when the browser gives none (csv, xlsx on some systems)
const BY_EXTENSION: Record<string, string> = { ...Object.fromEntries(Object.entries(CHAT_FILE_TYPES).map(([type, ext]) => [ext, type])), jpeg: "image/jpeg" };
const typeOf = (file: File) => (CHAT_FILE_TYPES[file.type] ? file.type : BY_EXTENSION[file.name.split(".").pop()?.toLowerCase() || ""]);

const encryptFile = async (bytes: ArrayBuffer) => {
    const key = randomBytes(32);
    const nonce = randomBytes(12);
    const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
    return { key, nonce, body: new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, bytes)) };
};

const decryptFile = async (file: ChatFile, cipher: ArrayBuffer) => {
    const aes = await crypto.subtle.importKey("raw", fromBase64Url(file.key), "AES-GCM", false, ["decrypt"]);
    return new Blob([await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(file.nonce) }, aes, cipher)], { type: file.type });
};

//-- an image full size over the page: centered on a dark backdrop; the close button, Escape or a click outside close it
function ImagePreview({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    return createPortal(
        <div
            role="dialog"
            aria-modal="true"
            aria-label={name}
            onClick={(event) => event.target === event.currentTarget && onClose()}
            style={{ position: "fixed", inset: 0, zIndex: 50, background: "rgba(0, 0, 0, 0.8)", display: "flex", alignItems: "center", justifyContent: "center", padding: 48 }}>
            <img src={url} alt={name} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: 4, display: "block" }} />
            <button
                type="button"
                onClick={onClose}
                aria-label={getText(<Tlt id="team.chat.closePreview" />)}
                style={{ position: "absolute", top: 16, right: 16, width: 36, height: 36, display: "flex", alignItems: "center", justifyContent: "center", border: 0, borderRadius: "50%", background: "rgba(255, 255, 255, 0.15)", color: "#fff", cursor: "pointer" }}>
                <Icon name="close" size={20} />
            </button>
        </div>,
        document.body,
    );
}

function FileView({ agentId, file }: { agentId: string; file: ChatFile }) {
    const [url, setUrl] = useState<string>();
    const [previewing, setPreviewing] = useState(false);
    const [downloading, setDownloading] = useState(false);
    const closePreview = useCallback(() => setPreviewing(false), []);
    const image = file.type.startsWith("image/");

    const load = useCallback(async () => {
        const signed = await getAPI(ChatApi).fileUrl(agentId, { objectKey: file.objectKey });
        if (!signed) return undefined;
        const blob = await decryptFile(file, await (await fetch(signed.url)).arrayBuffer());
        return URL.createObjectURL(blob);
    }, [agentId, file]);

    useEffect(() => {
        if (!image) return;
        let revoked: string | undefined;
        void load().then((objectUrl) => {
            revoked = objectUrl;
            setUrl(objectUrl);
        });
        return () => {
            if (revoked) URL.revokeObjectURL(revoked);
        };
    }, [image, load]);

    const download = async () => {
        if (downloading) return;
        setDownloading(true);
        try {
            const objectUrl = url || (await load());
            if (!objectUrl) return;
            const link = document.createElement("a");
            link.href = objectUrl;
            link.download = file.name;
            link.click();
        } finally {
            setDownloading(false);
        }
    };

    //-- images show inline; every file, image or not, has its name and a download button
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, alignSelf: "flex-start", maxWidth: 360 }}>
            {image && url && (
                <button type="button" onClick={() => setPreviewing(true)} aria-label={getText(<Tlt id="team.chat.preview" data={{ name: file.name }} />)} style={{ padding: 0, border: 0, background: "none", cursor: "zoom-in", alignSelf: "flex-start" }}>
                    <img src={url} alt={file.name} style={{ maxWidth: "100%", maxHeight: 320, borderRadius: 4, display: "block" }} />
                </button>
            )}
            {previewing && url && <ImagePreview url={url} name={file.name} onClose={closePreview} />}
            <div style={{ display: "flex", alignItems: "center", gap: 8, border: "1px solid var(--line-200)", borderRadius: 4, padding: "6px 8px" }}>
                {!image && <Icon name="file" size={20} />}
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.name}</span>
                <span className="meta">{Math.ceil(file.size / 1024)} KB</span>
                <button className="btn ghost sm" type="button" onClick={download} disabled={downloading} aria-busy={downloading} aria-label={getText(<Tlt id="team.chat.download" data={{ name: file.name }} />)}>
                    <Icon name="download" size={16} />
                </button>
            </div>
        </div>
    );
}

//-- messages in the order they were sent; a message read again replaces the one shown
const merged = (shown: ChatView[], page: ChatView[]) => {
    const byId = new Map(shown.map((view) => [view.id, view]));
    for (const view of page) byId.set(view.id, view);
    return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
};

//-- older messages are loaded once the log is scrolled this close to its top
const LOAD_OLDER_PX = 80;

//-- A message the owner sent that isn't on the platform yet: shown straight away with an empty circle, sent in order
//-- behind it (sealed, its files uploaded first). One that failed stays, marked, until the owner sends it again.
interface QueuedMessage {
    localId: string;
    agentId: string;
    text: string;
    files: File[];
    createdAt: number;
    failed?: boolean;
    refs: ChatRef[];
    //-- the message is the review of its task: recorded before it is sent (cleared once recorded)
    review?: ChatTaskRef["review"];
}

//-- the marker after the owner's own message: an empty circle while it's queued, a red one (click: send again) when it
//-- failed, and nothing once sent. It keeps its place either way, so the bubble doesn't move when it goes.
const MARKER = { width: 10, height: 10, borderRadius: "50%", boxSizing: "border-box", flex: "none", padding: 0 } as const;
function SendMarker({ state, onRetry }: { state: "sent" | "queued" | "failed"; onRetry?: () => void }) {
    if (state === "failed")
        return (
            <button type="button" onClick={onRetry} aria-label={getText(<Tlt id="team.chat.notSent" />)} title={getText(<Tlt id="team.chat.notSent" />)} data-testid="chat-retry" style={{ ...MARKER, border: "none", background: "var(--danger, #c0392b)", cursor: "pointer" }} />
        );
    if (state === "queued") return <span role="img" aria-label={getText(<Tlt id="team.chat.queued" />)} title={getText(<Tlt id="team.chat.queued" />)} style={{ ...MARKER, border: "1.5px solid currentColor" }} />;
    return <span aria-hidden="true" style={{ ...MARKER, visibility: "hidden" }} />;
}

const queuedMessage = (agentId: string, text: string, files: File[], refs: ChatRef[], review?: ChatTaskRef["review"]): QueuedMessage => ({ localId: toBase64Url(randomBytes(8)), agentId, text, files, createdAt: Date.now(), refs, ...(review && { review }) });

//-- `task`: the next message is about it (a chip above the box); with a review, sending it also records the review.
//-- A message can also answer an earlier one (Reply on it): a chip above the box too, then a quote in the message.
//-- `onOpenAgent`: takes the owner to the agent's page, where its computer (and so its key) is set up
export function AgentChat({ agentId, agentName, task, onTaskDone, onOpenAgent }: { agentId: string; agentName: string; task?: ChatTaskRef; onTaskDone?: () => void; onOpenAgent?: () => void }) {
    const [messages, setMessages] = useState<ChatView[]>();
    const [hasMore, setHasMore] = useState(false);
    const [loadingOlder, setLoadingOlder] = useState(false);
    //-- what is shown and whose chat it is, for the loaders (a live event and a scroll may both be reading a page)
    const shown = useRef<ChatView[]>(undefined);
    const shownFor = useRef<string>(undefined);
    //-- set before older messages go on top: the distance from the log's bottom, kept so the same message stays in view
    const keepFromBottom = useRef<number>(undefined);
    const [recipients, setRecipients] = useState<EnvelopeRecipient[]>([]);
    const [text, setText] = useState("");
    const [files, setFiles] = useState<File[]>([]);
    const [takeover, setTakeover] = useState<BrowserSessionOffer>();
    //-- the message the next one answers (kept with its chat: another agent's chat doesn't carry it over)
    const [replyTo, setReplyTo] = useState<{ agentId: string; view: ChatView }>();
    //-- a task a message refers to, opened over the page
    const [openedTask, setOpenedTask] = useState<Row>();
    const [queued, setQueued] = useState<QueuedMessage[]>([]);
    const queue = useRef<QueuedMessage[]>([]);
    const draining = useRef(false);
    //-- the queue is going out: the box and its send button wait for it
    const [sending, setSending] = useState(false);
    const opened = useRef(new Map<string, ChatView>());
    const fileInput = useRef<HTMLInputElement>(null);
    const box = useRef<HTMLTextAreaElement>(null);
    //-- the box takes the focus once it can be typed in (the agent's keys loaded, a send done), and again when a task is
    //-- attached
    const ready = recipients.length > 0;
    useEffect(() => {
        if (ready && !sending) box.current?.focus();
    }, [ready, sending, task]);

    //-- the message box grows with its text (one line to about eight), in every browser
    useEffect(() => {
        const element = box.current;
        if (!element) return;
        element.style.height = "auto";
        element.style.height = `${Math.min(element.scrollHeight + 2, 180)}px`;
    }, [text]);
    const log = useRef<HTMLDivElement>(null);

    const show = useCallback(
        (views: ChatView[]) => {
            shown.current = views;
            shownFor.current = agentId;
            setMessages(views);
        },
        [agentId],
    );

    //-- one page of the chat (the newest, or the one before `before`), opened and checked here
    const fetchPage = useCallback(async (before?: number) => {
        const history = await getAPI(ChatApi).history(agentId, before ? { before } : {});
        if (!history) return undefined;
        const keys = unlockedKeys();
        const tenantId = unlockedTenantId();
        const signingPublicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", keys.signing.publicKey)));

        //-- only keys the company key endorsed count, checked here
        const verifiers = new Map<string, WebKey>([[keys.id, keys.signing.publicKey]]);
        const agentRecipients: EnvelopeRecipient[] = [];
        for (const key of history.keys) {
            const claim = await agentKeyClaim(keys.id, key);
            if (claim.keyId !== key.keyId || !key.endorsement || !(await verifyAgentKeyEndorsement(signingPublicKey, claim, key.endorsement))) continue;
            verifiers.set(key.keyId, await crypto.subtle.importKey("raw", fromBase64Url(key.signingPublicKey), { name: "Ed25519" }, true, ["verify"]));
            agentRecipients.push({ id: key.keyId, publicKey: await crypto.subtle.importKey("raw", fromBase64Url(key.encryptionPublicKey), { name: "X25519" }, true, []) });
        }
        setRecipients(agentRecipients);

        const open = async (message: RuntimeMessage): Promise<ChatView> => {
            const base = { id: message.id, mine: !!message.fromUserId, createdAt: message.createdAt };
            try {
                const content = (await openJson(message.envelope, { context: contentContext.relay(tenantId, message.threadKey, message.dedupeKey), reader: tenantReader(keys), verify: (id) => verifiers.get(id) })) as ChatContent;
                return { ...base, text: typeof content.text === "string" ? content.text : "", files: Array.isArray(content.files) ? content.files : [], refs: readRefs(content.refs), ...(!message.fromUserId && content.browserSession && { browserSession: { ...content.browserSession, over: content.browserSession.expiresAt <= Date.now() } }) };
            } catch {
                return { ...base, unreadable: true };
            }
        };
        const views: ChatView[] = [];
        for (const message of history.messages) {
            const cached = opened.current.get(message.id);
            const view = cached && !cached.unreadable ? cached : await open(message);
            opened.current.set(message.id, view);
            views.push(view);
        }
        return { views, hasMore: history.hasMore };
    }, [agentId]);

    //-- The newest page: when the chat opens, on every live event and after sending, merged with what is shown. A full
    //-- page all newer than what is shown may leave a gap: the chat starts again from it.
    const load = useCallback(async () => {
        const page = await fetchPage();
        if (!page) return;
        //-- another agent's chat starts from its newest page
        const current = shownFor.current === agentId ? shown.current : undefined;
        const newest = current?.length ? current[current.length - 1].createdAt : 0;
        if (!current || (page.hasMore && page.views.length && page.views[0].createdAt > newest)) {
            show(page.views);
            setHasMore(page.hasMore);
            return;
        }
        show(merged(current, page.views));
    }, [agentId, fetchPage, show]);

    //-- the page before the oldest message shown, put on top
    const loadOlder = useCallback(async () => {
        const oldest = shown.current?.[0];
        if (!hasMore || loadingOlder || !oldest) return;
        setLoadingOlder(true);
        try {
            const page = await fetchPage(oldest.createdAt);
            if (!page || !shown.current || shownFor.current !== agentId) return;
            const known = new Set(shown.current.map((view) => view.id));
            const older = page.views.filter((view) => !known.has(view.id));
            const element = log.current;
            if (element) keepFromBottom.current = element.scrollHeight - element.scrollTop;
            show(merged(shown.current, older));
            setHasMore(page.hasMore && older.length > 0);
        } finally {
            setLoadingOlder(false);
        }
    }, [agentId, fetchPage, hasMore, loadingOlder, show]);

    //-- new messages arrive as live events (the agent's reply, or the owner's from another tab)
    useEffect(() => {
        void load();
    }, [load]);
    //-- the agent is writing its reply: dots until it sends, says it stopped, or goes quiet (CHAT_TYPING_TTL_MS)
    const [typing, setTyping] = useState(false);
    useRealtime(
        [RealtimeEventType.CHAT],
        (event) => {
            if (event?.fromAgent) setTyping(false);
            void load();
        },
        agentId,
    );
    useRealtime([RealtimeEventType.CHAT_TYPING], (event) => setTyping(event?.typing === true), agentId);
    useEffect(() => {
        if (!typing) return;
        const timer = window.setTimeout(() => setTyping(false), CHAT_TYPING_TTL_MS);
        return () => window.clearTimeout(timer);
    }, [typing]);

    //-- older messages on top: the message that was in view stays there
    useLayoutEffect(() => {
        const element = log.current;
        if (!element || keepFromBottom.current === undefined) return;
        element.scrollTop = element.scrollHeight - keepFromBottom.current;
        keepFromBottom.current = undefined;
    }, [messages]);

    //-- a new message (or the chat opening): the newest in view, scrolling the log only (scrollIntoView would scroll the
    //-- page too)
    const newestId = messages?.length ? messages[messages.length - 1].id : undefined;
    useEffect(() => {
        const element = log.current;
        if (element) element.scrollTop = element.scrollHeight;
    }, [newestId, typing]);

    //-- a page that doesn't fill the log can't be scrolled up: the next one is loaded straight away
    useEffect(() => {
        const element = log.current;
        if (element && hasMore && element.scrollHeight <= element.clientHeight) void loadOlder();
    }, [messages, hasMore, loadOlder]);

    //-- going to a replied message: in the log, scrolled to (the log only) and marked a moment; not loaded yet, older
    //-- pages are loaded until it is (each page shown comes back here); gone from the chat, it's said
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
    const goTo = (id: string) => {
        seeking.current = id;
        seek();
    };
    const reply = (view: ChatView) => {
        setReplyTo({ agentId, view });
        box.current?.focus();
    };
    const replying = replyTo?.agentId === agentId ? replyTo.view : undefined;

    //-- what a message refers to, above its text: each kind its own way
    const refsOf = (refs: ChatRef[] = []) =>
        refs.map((ref) =>
            ref.kind === "task" ? (
                <TaskRefView key={`task:${ref.id}`} taskRef={ref} onOpen={setOpenedTask} />
            ) : (
                <ReplyQuote key={`reply:${ref.id}`} author={ref.fromAgent ? agentName : getText(<Tlt id="team.chat.you" />)} text={ref.text} onGo={() => goTo(ref.id)} />
            ),
        );

    const pick = (list: FileList | null) => {
        for (const file of Array.from(list || [])) {
            if (!typeOf(file)) notify({ message: getText(<Tlt id="team.chat.fileType" data={{ name: file.name }} />), kind: "error" });
            else if (file.size > CHAT_FILE_MAX_BYTES) notify({ message: getText(<Tlt id="team.chat.fileSize" data={{ name: file.name }} />), kind: "error" });
            else setFiles((current) => [...current, file]);
        }
        if (fileInput.current) fileInput.current.value = "";
    };

    //-- one queued message, sealed and sent; false when it didn't go
    const deliver = async (message: QueuedMessage) => {
        //-- the review first: once recorded, its feedback is the task's own and can't be lost with this message (a tab
        //-- closed before it is sent); a failure is said and nothing is sent
        if (message.review) {
            try {
                await message.review.record(message.text);
            } catch {
                notify({ message: getText(<Tlt id="team.chat.reviewFailed" />), kind: "error" });
                return false;
            }
            message.review = undefined;
        }
        try {
            const keys = unlockedKeys();
            const sealed: ChatFile[] = [];
            for (const file of message.files) {
                const { key, nonce, body: cipher } = await encryptFile(await file.arrayBuffer());
                const upload = await getAPI(ChatApi).uploadFile(message.agentId, { size: cipher.byteLength });
                if (!upload) return false;
                const put = await fetch(upload.url, { method: "PUT", body: cipher });
                if (!put.ok) return false;
                sealed.push({ name: file.name, type: typeOf(file) || file.type, size: file.size, objectKey: upload.objectKey, key: toBase64Url(key), nonce: toBase64Url(nonce) });
            }
            const dedupeKey = toBase64Url(randomBytes(16));
            const content: ChatContent = {
                text: message.text,
                ...(sealed.length && { files: sealed }),
                ...(message.refs.length && { refs: message.refs }),
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            };
            const envelope = await sealJson(content, {
                context: contentContext.relay(unlockedTenantId(), `console:${message.agentId}`, dedupeKey),
                recipients: [tenantRecipient(keys), ...recipients],
                writer: tenantWriter(keys),
            });
            const sent = await getAPI(ChatApi).send(message.agentId, { dedupeKey, envelope });
            if (!sent) return false;
            const view: ChatView = { id: sent.id, mine: true, createdAt: sent.createdAt, text: message.text, files: sealed, refs: message.refs };
            opened.current.set(sent.id, view);
            //-- the sent message takes the queued one's place at once (the next load confirms it)
            if (shownFor.current === message.agentId && shown.current) show(merged(shown.current, [view]));
            return true;
        } catch {
            return false;
        }
    };

    const setQueue = (next: QueuedMessage[]) => {
        queue.current = next;
        setQueued(next);
    };

    //-- the queue goes out in order, one at a time; a failed message stops it (what follows waits behind it)
    const drain = async () => {
        if (draining.current) return;
        draining.current = true;
        setSending(true);
        try {
            for (let next = queue.current.find((message) => !message.failed); next; next = queue.current.find((message) => !message.failed)) {
                const current = next;
                if (await deliver(current)) setQueue(queue.current.filter((message) => message.localId !== current.localId));
                else {
                    setQueue(queue.current.map((message) => (message.localId === current.localId ? { ...message, failed: true } : message)));
                    break;
                }
            }
        } finally {
            draining.current = false;
            setSending(false);
        }
    };

    const send = () => {
        const body = text.trim().slice(0, CHAT_TEXT_MAX);
        if ((!body && !files.length) || !recipients.length || sending) return;
        if (task?.review && !body) return notify({ message: getText(<Tlt id="team.chat.reviewNeedsText" />), kind: "error" });
        const reply = replyTo?.agentId === agentId ? replyTo.view : undefined;
        const refs: ChatRef[] = [
            ...(task ? [{ kind: "task" as const, id: task.id, summary: task.summary, ...(task.review && { review: "REOPEN" as const }) }] : []),
            ...(reply ? [{ kind: "reply_message" as const, id: reply.id, text: excerptOf(reply), fromAgent: !reply.mine }] : []),
        ];
        setQueue([...queue.current, queuedMessage(agentId, body, files, refs, task?.review)]);
        setText("");
        setFiles([]);
        setReplyTo(undefined);
        if (task) onTaskDone?.();
        void drain();
    };

    const retry = (localId: string) => {
        setQueue(queue.current.map((message) => (message.localId === localId ? { ...message, failed: false } : message)));
        void drain();
    };

    //-- leaving with messages not sent yet: the browser asks first (they would be lost)
    useEffect(() => {
        if (!queued.length) return;
        const warn = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = getText(<Tlt id="team.chat.unsent" />);
            return event.returnValue;
        };
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [queued.length]);

    return (
        //-- fills what holds it (the chat panel): only the messages scroll
        <section
            aria-label={getText(<Tlt id="team.chat.title" data={{ name: agentName }} />)}
            style={{ display: "flex", flexDirection: "column", gap: 12, boxSizing: "border-box", flex: 1, minHeight: 0 }}>
            <div
                ref={log}
                role="log"
                aria-live="polite"
                onScroll={(event) => event.currentTarget.scrollTop < LOAD_OLDER_PX && void loadOlder()}
                style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 10, overflowY: "auto", padding: "4px 2px" }}>
                {loadingOlder && <p className="meta" style={{ margin: 0, alignSelf: "center" }}><Tlt id="team.chat.loadingOlder" /></p>}
                {messages && !messages.length && <p className="meta" style={{ margin: 0 }}><Tlt id="team.chat.empty" data={{ name: agentName }} /></p>}
                {messages?.map((message) => (
                    <div key={message.id} className="chat-message" data-testid="chat-message" data-message-id={message.id} data-mine={message.mine} style={{ alignSelf: message.mine ? "flex-end" : "flex-start", maxWidth: "75%", minWidth: 0, overflowWrap: "anywhere", display: "flex", flexDirection: "column", gap: 6, padding: "8px 12px", borderRadius: 6, background: message.mine ? "var(--signal-tint, var(--bg-300))" : "var(--bg-300)", border: "1px solid var(--line-100)" }}>
                        <span className="meta" style={{ fontSize: 11, display: "flex", alignItems: "center", gap: 6 }}>
                            {message.mine ? <Tlt id="team.chat.you" /> : agentName} · {new Date(message.createdAt).toLocaleTimeString()}
                            {message.mine && <SendMarker state="sent" />}
                            {!message.unreadable && (
                                <button type="button" className="chat-reply" onClick={() => reply(message)} data-testid="chat-reply">
                                    <Tlt id="team.chat.reply" />
                                </button>
                            )}
                        </span>
                        {message.unreadable ? (
                            <span className="meta"><Tlt id="team.chat.unreadable" /></span>
                        ) : (
                            <>
                                {refsOf(message.refs)}
                                {message.text && (message.mine ? <span style={{ whiteSpace: "pre-wrap", fontSize: 14, lineHeight: "20px" }}>{message.text}</span> : <Markdown text={message.text} />)}
                                {message.files?.map((file) => <FileView key={file.objectKey} agentId={agentId} file={file} />)}
                                {message.browserSession &&
                                    (!message.browserSession.over ? (
                                        <button type="button" className="btn primary sm" style={{ alignSelf: "flex-start", marginTop: 6 }} onClick={() => setTakeover(message.browserSession)} data-testid="browser-open">
                                            <Tlt id="team.browser.open" />
                                        </button>
                                    ) : (
                                        <span className="meta"><Tlt id="team.browser.over" /></span>
                                    ))}
                            </>
                        )}
                    </div>
                ))}
                {queued
                    .filter((message) => message.agentId === agentId)
                    .map((message) => (
                        <div key={message.localId} data-testid="chat-message" data-mine data-queued style={{ alignSelf: "flex-end", maxWidth: "75%", minWidth: 0, overflowWrap: "anywhere", display: "flex", flexDirection: "column", gap: 6, padding: "8px 12px", borderRadius: 6, background: "var(--signal-tint, var(--bg-300))", border: "1px solid var(--line-100)" }}>
                            <span className="meta" style={{ fontSize: 11, display: "flex", alignItems: "center", gap: 6 }}>
                                <Tlt id="team.chat.you" /> · {new Date(message.createdAt).toLocaleTimeString()}
                                <SendMarker state={message.failed ? "failed" : "queued"} onRetry={() => retry(message.localId)} />
                            </span>
                            {refsOf(message.refs)}
                            {message.text && <span style={{ whiteSpace: "pre-wrap", fontSize: 14, lineHeight: "20px" }}>{message.text}</span>}
                            {message.files.map((file, index) => (
                                <span key={`${file.name}-${index}`} className="meta">{file.name}</span>
                            ))}
                        </div>
                    ))}
                {typing && (
                    <div className="typing-bubble" data-testid="chat-typing">
                        <span aria-hidden="true" />
                        <span aria-hidden="true" />
                        <span aria-hidden="true" />
                        <span className="sr-only"><Tlt id="team.chat.typing" data={{ name: agentName }} /></span>
                    </div>
                )}
            </div>

            {!recipients.length && messages && (
                <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    <span className="help" style={{ flex: "1 1 240px" }}><Tlt id="team.chat.keyNeeded" data={{ name: agentName }} /></span>
                    {onOpenAgent && <button className="btn secondary sm" type="button" onClick={onOpenAgent}><Tlt id="team.chat.setUpComputer" /></button>}
                </div>
            )}
            <Fields busy={sending}>
            {files.length > 0 && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {files.map((file, index) => (
                        <span key={`${file.name}-${index}`} className="chip">
                            {file.name}
                            <button type="button" className="btn ghost sm" aria-label={getText(<Tlt id="team.chat.removeFile" data={{ name: file.name }} />)} onClick={() => setFiles((current) => current.filter((_, at) => at !== index))} style={{ marginLeft: 4, padding: "0 4px" }}>×</button>
                        </span>
                    ))}
                </div>
            )}
            {task && (
                <span className="chip" style={{ alignSelf: "flex-start", maxWidth: "100%" }}>
                    <span aria-hidden="true">↳</span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={task.summary}>
                        <Tlt id={task.review ? "team.chat.taskReview" : "team.chat.taskAbout"} data={{ summary: task.summary }} />
                    </span>
                    <button type="button" className="btn ghost sm" aria-label={getText(<Tlt id="team.chat.taskRemove" />)} onClick={onTaskDone} style={{ marginLeft: 4, padding: "0 4px" }}>×</button>
                </span>
            )}
            {replying && (
                <span className="chip" style={{ alignSelf: "flex-start", maxWidth: "100%" }} data-testid="chat-replying">
                    <span aria-hidden="true">↩</span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={excerptOf(replying)}>
                        <Tlt id="team.chat.replyingTo" data={{ name: replying.mine ? getText(<Tlt id="team.chat.you" />) : agentName, text: excerptOf(replying) }} />
                    </span>
                    <button type="button" className="btn ghost sm" aria-label={getText(<Tlt id="team.chat.replyRemove" />)} onClick={() => setReplyTo(undefined)} style={{ marginLeft: 4, padding: "0 4px" }}>×</button>
                </span>
            )}
            {/* one row, all 40px: attach, the message (grows with its text), send */}
            <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                <input ref={fileInput} type="file" multiple accept={CHAT_FILE_ACCEPT} hidden onChange={(event) => pick(event.target.files)} data-testid="chat-files" />
                <button
                    className="btn secondary"
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    aria-label={getText(<Tlt id="team.chat.attach" />)}
                    title={getText(<Tlt id="team.chat.attach" />)}
                    disabled={!recipients.length}
                    style={{ width: 40, height: 40, padding: 0, flex: "none" }}>
                    <Icon name="attach" size={16} />
                </button>
                <textarea
                    ref={box}
                    className="in"
                    aria-label={getText(<Tlt id="team.chat.placeholder" data={{ name: agentName }} />)}
                    placeholder={getText(<Tlt id={task?.review ? "team.chat.reviewPlaceholder" : "team.chat.placeholder"} data={{ name: agentName }} />)}
                    value={text}
                    maxLength={CHAT_TEXT_MAX}
                    disabled={!recipients.length}
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => event.key === "Enter" && !event.shiftKey && (event.preventDefault(), void send())}
                    rows={1}
                    style={{ flex: 1, boxSizing: "border-box", height: 40, minHeight: 40, maxHeight: 180, resize: "none", padding: "9px 12px", lineHeight: "20px" }}
                />
                <button className="btn primary" type="button" style={{ height: 40, flex: "none" }} onClick={send} disabled={!recipients.length || sending} aria-busy={sending}><Tlt id="team.chat.send" /></button>
            </div>
            </Fields>
            {takeover && <BrowserViewer offer={takeover} agentName={agentName} onClose={() => setTakeover(undefined)} />}
            {openedTask && <ChatTaskDialog key={openedTask.task.id} row={openedTask} onClose={() => setOpenedTask(undefined)} />}
        </section>
    );
}
