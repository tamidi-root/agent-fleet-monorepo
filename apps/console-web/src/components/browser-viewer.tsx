import { getText, Tlt } from "@clairejs/react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
    browserAad,
    type BrowserAudio,
    BROWSER_CHANNEL,
    BROWSER_DEFAULT_SETTINGS,
    type BrowserFrame,
    type BrowserInput,
    type BrowserMessage,
    BrowserMessageKind,
    BrowserQuality,
    BrowserRole,
    type BrowserSessionOffer,
    type BrowserSettings,
    fromBase64Url,
    randomBytes,
    toBase64Url,
} from "common";

import { openChannel } from "../helpers/realtime";

//-- Remote control of an agent's browser (common/browser-session.ts): the agent's page, live, over the whole window; the
//-- owner's mouse, wheel and keys go back to it in small batches with their timing. Sealed both ways with the session's
//-- key from the agent's message: the platform only relays. The owner picks the picture's quality and may turn the page's
//-- sound on (off at first): it plays here as it comes, a moment behind.

const BATCH_MS = 50;
//-- how far behind the page the sound plays, so that chunks arriving unevenly still play back to back
const SOUND_DELAY_S = 0.3;
type Status = "connecting" | "waiting" | "live" | "ended";

const isMessage = (value: unknown): value is BrowserMessage => !!value && typeof value === "object" && typeof (value as BrowserMessage).session === "string" && typeof (value as BrowserMessage).kind === "string";

export function BrowserViewer({ offer, agentName, onClose }: { offer: BrowserSessionOffer; agentName: string; onClose: () => void }) {
    const [status, setStatus] = useState<Status>("connecting");
    const [frame, setFrame] = useState<{ src: string; width: number; height: number; url?: string }>();
    const [reason, setReason] = useState<string>();
    const image = useRef<HTMLImageElement>(null);
    const surface = useRef<HTMLDivElement>(null);
    const send = useRef<(message: BrowserMessage) => void>(() => undefined);
    const queue = useRef<{ started: number; events: BrowserInput[] }>({ started: 0, events: [] });
    const sealed = useRef<(kind: BrowserMessageKind, value: unknown) => void>(() => undefined);
    const [settings, setSettings] = useState<BrowserSettings>(BROWSER_DEFAULT_SETTINGS);
    const [noSound, setNoSound] = useState(false);
    const sound = useRef<{ context?: AudioContext; at: number }>({ at: 0 });

    //-- 16-bit PCM from the agent, scheduled right after what is already playing (or a moment from now after a pause)
    const play = (audio: BrowserAudio) => {
        const context = sound.current.context;
        if (!context || !audio.pcm || !audio.rate) return;
        const bytes = fromBase64Url(audio.pcm);
        const samples = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
        const buffer = context.createBuffer(1, samples.length, audio.rate);
        const channel = buffer.getChannelData(0);
        for (let index = 0; index < samples.length; index++) channel[index] = samples[index] / 32768;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        const at = Math.max(sound.current.at, context.currentTime + SOUND_DELAY_S);
        source.start(at);
        sound.current.at = at + buffer.duration;
    };

    useEffect(() => {
        let closed = false;
        const key = crypto.subtle.importKey("raw", fromBase64Url(offer.key), "AES-GCM", false, ["encrypt", "decrypt"]);
        const aad = (from: BrowserRole) => new TextEncoder().encode(browserAad(offer.id, from));
        const join = () => channel.send({ session: offer.id, kind: BrowserMessageKind.JOIN });
        const open = async (message: BrowserMessage) =>
            JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(message.nonce!), additionalData: aad(BrowserRole.AGENT) }, await key, fromBase64Url(message.data!)))) as unknown;
        //-- a frame's parts, by its id, until the last one is in (an older frame still missing parts is dropped)
        const parts = new Map<number, string[]>();
        let shown = 0;
        const channel = openChannel(
            BROWSER_CHANNEL,
            (message) => {
                if (closed || !isMessage(message) || message.session !== offer.id) return;
                if (message.kind === BrowserMessageKind.JOINED) setStatus(message.reason === "peer" ? "live" : "waiting");
                else if (message.kind === BrowserMessageKind.PEER) setStatus("live");
                else if (message.kind === BrowserMessageKind.END) {
                    setStatus("ended");
                    setReason(message.reason);
                } else if (message.kind === BrowserMessageKind.FRAME && message.nonce && message.data) {
                    void (async () => {
                        const part = (await open(message)) as BrowserFrame;
                        if (closed || part.id <= shown) return;
                        const got = parts.get(part.id) ?? new Array<string>(part.parts);
                        got[part.part] = part.jpeg;
                        parts.set(part.id, got);
                        if (got.filter((piece) => piece !== undefined).length < part.parts) return;
                        shown = part.id;
                        for (const id of parts.keys()) if (id <= shown) parts.delete(id);
                        setStatus("live");
                        setFrame({ src: `data:image/jpeg;base64,${got.join("")}`, width: part.width, height: part.height, url: part.url });
                    })().catch(() => undefined);
                } else if (message.kind === BrowserMessageKind.AUDIO && message.nonce && message.data) {
                    void (async () => {
                        const audio = (await open(message)) as BrowserAudio;
                        if (closed) return;
                        if (audio.sound === false) {
                            setNoSound(true);
                            setSettings((current) => ({ ...current, sound: false }));
                        } else play(audio);
                    })().catch(() => undefined);
                }
            },
            () => join(),
        );
        send.current = (message) => channel.send(message);
        sealed.current = (kind, value) =>
            void (async () => {
                const nonce = randomBytes(12);
                const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad(BrowserRole.OWNER) }, await key, new TextEncoder().encode(JSON.stringify(value)));
                channel.send({ session: offer.id, kind, nonce: toBase64Url(nonce), data: toBase64Url(new Uint8Array(data)) });
            })();
        join();

        //-- the owner's input, every BATCH_MS while there is some
        const flush = setInterval(() => {
            const batch = queue.current.events;
            if (!batch.length) return;
            queue.current = { started: 0, events: [] };
            sealed.current(BrowserMessageKind.INPUT, batch);
        }, BATCH_MS);
        const expiry = setTimeout(() => {
            setStatus("ended");
            setReason("expired");
        }, Math.max(0, offer.expiresAt - Date.now()));
        return () => {
            closed = true;
            clearInterval(flush);
            clearTimeout(expiry);
            channel.close();
            void sound.current.context?.close();
            sound.current = { at: 0 };
        };
    }, [offer]);

    const change = (next: Partial<BrowserSettings>) => {
        const updated = { ...settings, ...next };
        setSettings(updated);
        //-- the sound plays from the owner's click (browsers start audio only from one)
        if (next.sound === true && !sound.current.context) sound.current = { context: new AudioContext(), at: 0 };
        if (next.sound === false && sound.current.context) {
            void sound.current.context.close();
            sound.current = { at: 0 };
        }
        sealed.current(BrowserMessageKind.SETTINGS, updated);
    };

    const push = (event: Omit<BrowserInput, "t"> & Record<string, unknown>) => {
        const now = performance.now();
        if (!queue.current.events.length) queue.current.started = now;
        queue.current.events.push({ ...event, t: Math.round(now - queue.current.started) } as BrowserInput);
    };

    const at = (event: { clientX: number; clientY: number }) => {
        const box = image.current?.getBoundingClientRect();
        if (!box?.width || !box.height) return undefined;
        return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
    };

    const hasFrame = frame !== undefined;
    //-- the wheel needs a listener that may cancel it (React's is passive)
    useEffect(() => {
        const element = image.current;
        if (!element) return;
        const onWheel = (event: WheelEvent) => {
            event.preventDefault();
            const point = at(event);
            if (point) push({ type: "wheel", ...point, dx: event.deltaX, dy: event.deltaY });
        };
        element.addEventListener("wheel", onWheel, { passive: false });
        return () => element.removeEventListener("wheel", onWheel);
    }, [hasFrame]);

    useEffect(() => surface.current?.focus(), []);

    const pointer = (type: "move" | "down" | "up") => (event: React.PointerEvent<HTMLImageElement>) => {
        if (status !== "live") return;
        event.preventDefault();
        const point = at(event);
        if (!point) return;
        const button = event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
        push(type === "move" ? { type, ...point } : { type, ...point, button });
    };

    const key = (down: boolean) => (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (status !== "live") return;
        event.preventDefault();
        push({ type: "key", down, key: event.key, code: event.code, ...(down && event.key.length === 1 && !event.ctrlKey && !event.metaKey && { text: event.key }) });
    };

    const done = () => {
        if (status !== "ended") send.current({ session: offer.id, kind: BrowserMessageKind.END });
        onClose();
    };

    return createPortal(
        <div
            ref={surface}
            role="dialog"
            aria-modal="true"
            aria-label={getText(<Tlt id="team.browser.title" data={{ name: agentName }} />)}
            tabIndex={0}
            onKeyDown={key(true)}
            onKeyUp={key(false)}
            data-testid="browser-viewer"
            style={{ position: "fixed", inset: 0, zIndex: 60, background: "#111", display: "flex", flexDirection: "column", outline: "none" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 16px", color: "#eee", fontSize: 13 }}>
                <strong><Tlt id="team.browser.title" data={{ name: agentName }} /></strong>
                <span data-testid="browser-status" style={{ opacity: 0.75 }}>
                    {status === "ended" ? <Tlt id={reason === "expired" ? "team.browser.expired" : "team.browser.ended"} /> : <Tlt id={`team.browser.${status}`} />}
                </span>
                {frame?.url && <span style={{ opacity: 0.6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{frame.url}</span>}
                <select
                    aria-label={getText(<Tlt id="team.browser.quality" />)}
                    value={settings.quality}
                    disabled={status === "ended"}
                    onChange={(event) => change({ quality: event.target.value as BrowserQuality })}
                    onKeyDown={(event) => event.stopPropagation()}
                    onKeyUp={(event) => event.stopPropagation()}
                    style={{ marginLeft: "auto" }}
                    data-testid="browser-quality">
                    {Object.values(BrowserQuality).map((quality) => (
                        <option key={quality} value={quality}>
                            {getText(<Tlt id={`team.browser.quality.${quality}`} />)}
                        </option>
                    ))}
                </select>
                <button
                    type="button"
                    className="btn sm"
                    aria-pressed={settings.sound}
                    disabled={status === "ended" || noSound}
                    title={noSound ? getText(<Tlt id="team.browser.noSound" />) : undefined}
                    onClick={() => change({ sound: !settings.sound })}
                    data-testid="browser-sound">
                    <Tlt id={noSound ? "team.browser.noSound" : settings.sound ? "team.browser.soundOn" : "team.browser.soundOff"} />
                </button>
                <button type="button" className="btn primary sm" onClick={done} data-testid="browser-done">
                    <Tlt id={status === "ended" ? "team.browser.close" : "team.browser.done"} />
                </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 8 }}>
                {frame ? (
                    <img
                        ref={image}
                        src={frame.src}
                        alt={getText(<Tlt id="team.browser.page" />)}
                        draggable={false}
                        onPointerMove={pointer("move")}
                        onPointerDown={pointer("down")}
                        onPointerUp={pointer("up")}
                        onContextMenu={(event) => event.preventDefault()}
                        style={{ maxWidth: "100%", maxHeight: "100%", aspectRatio: `${frame.width} / ${frame.height}`, cursor: status === "live" ? "default" : "not-allowed", userSelect: "none", opacity: status === "ended" ? 0.5 : 1 }}
                    />
                ) : (
                    <span style={{ color: "#aaa" }}><Tlt id={status === "ended" ? "team.browser.ended" : "team.browser.waiting"} /></span>
                )}
            </div>
        </div>,
        document.body,
    );
}
