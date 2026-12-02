import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { Icon } from "ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
    agentKeyClaim,
    CHAT_FILE_ACCEPT,
    CHAT_FILE_MAX_BYTES,
    CHAT_FILE_TYPES,
    CHAT_TEXT_MAX,
    ChatApi,
    type ChatContent,
    type ChatFile,
    contentContext,
    type EnvelopeRecipient,
    fromBase64Url,
    openJson,
    randomBytes,
    RealtimeEventType,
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
import { notify } from "../helpers/notify";
import { Markdown } from "./markdown";

//-- Chat with an agent (design/agent-runtime-plan.md §9). Everything is sealed here: messages for the agent's endorsed
//-- keys and the company key, files with a key of their own that travels inside the message. The agent's replies are
//-- checked against its endorsed key before they are shown.

//-- the chat never gets shorter than this (a very small window scrolls the page instead)
const MIN_HEIGHT = 360;

interface ChatView {
    id: string;
    mine: boolean;
    createdAt: number;
    text?: string;
    files?: ChatFile[];
    unreadable?: boolean;
}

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
        const objectUrl = url || (await load());
        if (!objectUrl) return;
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = file.name;
        link.click();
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
                <button className="btn ghost sm" type="button" onClick={download} aria-label={getText(<Tlt id="team.chat.download" data={{ name: file.name }} />)}>
                    <Icon name="download" size={16} />
                </button>
            </div>
        </div>
    );
}

export function AgentChat({ agentId, agentName }: { agentId: string; agentName: string }) {
    const [messages, setMessages] = useState<ChatView[]>();
    const [recipients, setRecipients] = useState<EnvelopeRecipient[]>([]);
    const [text, setText] = useState("");
    const [files, setFiles] = useState<File[]>([]);
    const [sending, setSending] = useState(false);
    const opened = useRef(new Map<string, ChatView>());
    const fileInput = useRef<HTMLInputElement>(null);
    const box = useRef<HTMLTextAreaElement>(null);

    //-- the message box grows with its text (one line to about eight), in every browser
    useEffect(() => {
        const element = box.current;
        if (!element) return;
        element.style.height = "auto";
        element.style.height = `${Math.min(element.scrollHeight + 2, 180)}px`;
    }, [text]);
    const panel = useRef<HTMLElement>(null);
    const log = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState<number>();

    //-- the chat fills the rest of the viewport and only its messages scroll (the page doesn't): its height is what's
    //-- left below where it starts, less the page's bottom padding
    useLayoutEffect(() => {
        const fit = () => {
            const element = panel.current;
            if (!element) return;
            const top = element.getBoundingClientRect().top + window.scrollY;
            const padding = parseFloat(getComputedStyle(element.closest(".af-main") || document.body).paddingBottom) || 0;
            setHeight(Math.max(MIN_HEIGHT, Math.floor(window.innerHeight - top - padding)));
        };
        fit();
        window.addEventListener("resize", fit);
        return () => window.removeEventListener("resize", fit);
    }, []);

    const load = useCallback(async () => {
        const history = await getAPI(ChatApi).history(agentId);
        if (!history) return;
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
                return { ...base, text: typeof content.text === "string" ? content.text : "", files: Array.isArray(content.files) ? content.files : [] };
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
        setMessages(views);
    }, [agentId]);

    //-- new messages arrive as live events (the agent's reply, or the owner's from another tab)
    useEffect(() => {
        void load();
    }, [load]);
    useRealtime([RealtimeEventType.CHAT], () => void load(), agentId);

    //-- the newest message in view, scrolling the log only (scrollIntoView would scroll the page too)
    useEffect(() => {
        const element = log.current;
        if (element) element.scrollTop = element.scrollHeight;
    }, [messages?.length]);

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
        if ((!body && !files.length) || sending || !recipients.length) return;
        setSending(true);
        try {
            const keys = unlockedKeys();
            const sealed: ChatFile[] = [];
            for (const file of files) {
                const { key, nonce, body: cipher } = await encryptFile(await file.arrayBuffer());
                const upload = await getAPI(ChatApi).uploadFile(agentId, { size: cipher.byteLength });
                if (!upload) return;
                const put = await fetch(upload.url, { method: "PUT", body: cipher });
                if (!put.ok) throw new Error(`upload ${put.status}`);
                sealed.push({ name: file.name, type: typeOf(file) || file.type, size: file.size, objectKey: upload.objectKey, key: toBase64Url(key), nonce: toBase64Url(nonce) });
            }
            const dedupeKey = toBase64Url(randomBytes(16));
            const content: ChatContent = { text: body, ...(sealed.length && { files: sealed }) };
            const envelope = await sealJson(content, {
                context: contentContext.relay(unlockedTenantId(), `console:${agentId}`, dedupeKey),
                recipients: [tenantRecipient(keys), ...recipients],
                writer: tenantWriter(keys),
            });
            const sent = await getAPI(ChatApi).send(agentId, { dedupeKey, envelope });
            if (sent) {
                opened.current.set(sent.id, { id: sent.id, mine: true, createdAt: sent.createdAt, text: body, files: sealed });
                setText("");
                setFiles([]);
                await load();
            }
        } finally {
            setSending(false);
        }
    };

    return (
        <section
            ref={panel}
            className="card"
            aria-label={getText(<Tlt id="team.chat.title" data={{ name: agentName }} />)}
            style={{ display: "flex", flexDirection: "column", gap: 12, boxSizing: "border-box", height: height ?? MIN_HEIGHT }}>
            <div ref={log} role="log" aria-live="polite" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 10, overflowY: "auto", padding: "4px 2px" }}>
                {messages && !messages.length && <p className="meta" style={{ margin: 0 }}><Tlt id="team.chat.empty" data={{ name: agentName }} /></p>}
                {messages?.map((message) => (
                    <div key={message.id} data-testid="chat-message" data-mine={message.mine} style={{ alignSelf: message.mine ? "flex-end" : "flex-start", maxWidth: "75%", display: "flex", flexDirection: "column", gap: 6, padding: "8px 12px", borderRadius: 6, background: message.mine ? "var(--signal-tint, var(--bg-300))" : "var(--bg-300)", border: "1px solid var(--line-100)" }}>
                        <span className="meta" style={{ fontSize: 11 }}>{message.mine ? <Tlt id="team.chat.you" /> : agentName} · {new Date(message.createdAt).toLocaleTimeString()}</span>
                        {message.unreadable ? (
                            <span className="meta"><Tlt id="team.chat.unreadable" /></span>
                        ) : (
                            <>
                                {message.text && (message.mine ? <span style={{ whiteSpace: "pre-wrap", fontSize: 14, lineHeight: "20px" }}>{message.text}</span> : <Markdown text={message.text} />)}
                                {message.files?.map((file) => <FileView key={file.objectKey} agentId={agentId} file={file} />)}
                            </>
                        )}
                    </div>
                ))}
            </div>

            {!recipients.length && messages && <span className="help"><Tlt id="team.chat.keyNeeded" data={{ name: agentName }} /></span>}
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
                    placeholder={getText(<Tlt id="team.chat.placeholder" data={{ name: agentName }} />)}
                    value={text}
                    maxLength={CHAT_TEXT_MAX}
                    disabled={!recipients.length}
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => event.key === "Enter" && !event.shiftKey && (event.preventDefault(), void send())}
                    rows={1}
                    style={{ flex: 1, boxSizing: "border-box", height: 40, minHeight: 40, maxHeight: 180, resize: "none", padding: "9px 12px", lineHeight: "20px" }}
                />
                <button className="btn primary" type="button" style={{ height: 40, flex: "none" }} onClick={send} disabled={sending || !recipients.length || (!text.trim() && !files.length)}><Tlt id={sending ? "team.chat.sending" : "team.chat.send"} /></button>
            </div>
        </section>
    );
}
