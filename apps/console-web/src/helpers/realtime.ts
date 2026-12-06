import { AbstractTokenManager, DefaultClientSocketManager, type IWebSocket } from "@clairejs/client";
import { getServiceProvider, type IClientSocket } from "@clairejs/core";
import { useEffect, useRef } from "react";

import { EVENTS_CHANNEL, isRealtimeEvent, type RealtimeEvent, RealtimeEventType } from "common";

import { config } from "../config";
import { HttpClient } from "./http";
import { getSelectedTenant } from "./preferences";

//-- The console's live events (shared/common realtime.ts): one socket to wss.<domain> while the console is open and
//-- signed in. Events only say what changed; each view refetches what it shows. A view hears its events and, after the
//-- socket reconnects (events sent while it was down are gone), is asked to catch up once.

//-- a handler gets the event, or nothing after a reconnect (catch up on everything)
type Handler = (event?: RealtimeEvent) => void;
type Listener = { types: RealtimeEventType[]; agentId?: string; handler: Handler };
const listeners = new Set<Listener>();

//-- a token that expires within this is renewed first: the handshake refuses an expired one
const TOKEN_SKEW_MS = 30_000;

class BrowserWebSocket implements IWebSocket {
    constructor(private readonly ws: WebSocket) {}

    onopen(listener: () => void) {
        this.ws.onopen = () => listener();
    }

    onmessage(listener: (data: unknown) => void) {
        this.ws.onmessage = (event) => listener(event.data);
    }

    onclose(listener: (err?: unknown) => void) {
        this.ws.onclose = (event) => listener(event);
    }

    close() {
        this.ws.close();
    }

    send(data: unknown) {
        this.ws.send(JSON.stringify(data));
    }
}

const connect = async (): Promise<IWebSocket> => {
    const injector = getServiceProvider().getInjector();
    const tokens = injector.resolve(AbstractTokenManager);
    let token = await tokens.getAccessToken();
    if (token?.expiration && token.expiration - TOKEN_SKEW_MS <= Date.now()) {
        await injector.resolve(HttpClient).renewAccessToken().catch(() => undefined);
        token = await tokens.getAccessToken();
    }
    const url = token?.token ? `${config.SOCKET_URL}?token=${encodeURIComponent(token.token)}` : config.SOCKET_URL;
    return new BrowserWebSocket(new WebSocket(url));
};

const deliver = (event: RealtimeEvent) => {
    //-- one company at a time: another company's events aren't for this console
    if (event.tenantId !== getSelectedTenant()) return;
    for (const listener of listeners) {
        if (listener.types.includes(event.type) && (!listener.agentId || !event.agentId || listener.agentId === event.agentId)) listener.handler(event);
    }
};

//-- while the console is open and signed in; returns the stop function
export const startRealtime = () => {
    const manager = new DefaultClientSocketManager(connect);
    const socket: IClientSocket = manager.create();
    socket.onMessage((message, channel) => channel === EVENTS_CHANNEL && isRealtimeEvent(message) && deliver(message));
    socket.onReconnect(() => {
        for (const listener of listeners) listener.handler();
    });
    socket.joinChannels([EVENTS_CHANNEL]);
    return () => {
        socket.close();
        manager.forceDisconnect();
    };
};

//-- outside React (key sync): `handler` on these events and after a reconnect; returns the unsubscribe function
export const onRealtime = (types: RealtimeEventType[], handler: Handler, agentId?: string) => {
    const listener: Listener = { types, handler, ...(agentId && { agentId }) };
    listeners.add(listener);
    return () => void listeners.delete(listener);
};

//-- a view refetches on its events (for one agent's, with agentId) and after a reconnect
export const useRealtime = (types: RealtimeEventType[], handler: Handler, agentId?: string, enabled = true) => {
    const latest = useRef(handler);
    useEffect(() => {
        latest.current = handler;
    });
    const key = types.join(",");
    useEffect(() => {
        if (!enabled) return;
        return onRealtime(key.split(",").filter((type): type is RealtimeEventType => Object.values<string>(RealtimeEventType).includes(type)), (event) => latest.current(event), agentId);
    }, [key, agentId, enabled]);
};

//-- a socket of its own for one channel (remote control of an agent's browser): messages from the channel to `onMessage`;
//-- `onReconnect` after the socket came back (what was sent meanwhile is gone)
export const openChannel = (channel: string, onMessage: (message: unknown) => void, onReconnect?: () => void) => {
    const manager = new DefaultClientSocketManager(connect);
    const socket: IClientSocket = manager.create();
    socket.onMessage((message, from) => from === channel && onMessage(message));
    if (onReconnect) socket.onReconnect(onReconnect);
    socket.joinChannels([channel]);
    return {
        send: (message: unknown) => socket.send(message, channel),
        close: () => {
            socket.close();
            manager.forceDisconnect();
        },
    };
};
