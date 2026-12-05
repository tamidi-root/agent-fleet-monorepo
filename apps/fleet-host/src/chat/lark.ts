import type { Channel } from "./channels.js";
import type { Fetch } from "./slack.js";
import type { ChatAccount, ChatItem } from "./store.js";

//-- One Lark workspace's (tenant's) watch on this machine. Lark pushes messages only to apps' bots, and an agent is a
//-- person there, so the chats its agents here are in are read with their own user tokens: each chat once, whichever
//-- of them is in it, and each new message handed to the agents it is for (a direct chat with them, a mention of
//-- them, or a reply in a thread they are in).

const CHATS_EVERY_MS = 2 * 60_000;
const MAX_THREADS = 2000;

export class LarkError extends Error {}

interface LarkMessage {
    message_id: string;
    root_id?: string;
    msg_type?: string;
    create_time?: string;
    deleted?: boolean;
    sender?: { id?: string };
    body?: { content?: string };
    mentions?: { key?: string; id?: string | { open_id?: string }; name?: string }[];
}

interface Chat {
    mode: string;
    //-- this machine's agents in it, by open_id
    members: Set<string>;
}

export interface LarkWorkspaceState {
    //-- where each chat was read up to (ms)
    read: Record<string, number>;
    //-- a thread's root message → the agents here in it
    threads: Record<string, string[]>;
}

export const mentionIds = (message: LarkMessage) =>
    (message.mentions || []).map((mention) => (typeof mention.id === "object" ? mention.id?.open_id : mention.id)).filter((id): id is string => !!id);

//-- what a message says, as text: mentions as @name, a rich post flattened, anything else named ([image], [file])
export const textOf = (message: LarkMessage) => {
    let content: Record<string, unknown> = {};
    try {
        content = JSON.parse(message.body?.content || "{}") as Record<string, unknown>;
    } catch {
        content = {};
    }
    let text: string;
    if (message.msg_type === "text") text = String(content.text || "");
    else if (message.msg_type === "post") {
        const localized = "content" in content ? content : (Object.values(content).find((value) => !!value && typeof value === "object") as Record<string, unknown> | undefined) || {};
        const lines = localized.title ? [String(localized.title)] : [];
        for (const line of (localized.content as { tag?: string; text?: string; user_name?: string }[][] | undefined) || []) {
            lines.push(
                (line || [])
                    .map((part) => (["text", "a", "md", "code_block"].includes(part.tag || "") ? part.text || "" : part.tag === "at" ? `@${part.user_name || "someone"}` : part.tag ? `[${part.tag}]` : ""))
                    .join(""),
            );
        }
        text = lines.join("\n");
    } else return `[${message.msg_type || "message"}]`;
    for (const mention of message.mentions || []) if (mention.key) text = text.split(mention.key).join(`@${mention.name || "someone"}`);
    return text.trim();
};

const filesOf = (message: LarkMessage) => {
    if (!["file", "image", "media", "audio"].includes(message.msg_type || "")) return [];
    try {
        return [String((JSON.parse(message.body?.content || "{}") as { file_name?: string }).file_name || message.msg_type)];
    } catch {
        return [String(message.msg_type)];
    }
};

export class LarkApi {
    constructor(private readonly fetchImpl: Fetch = fetch) {}

    async get<T>(domain: string, token: string, apiPath: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
        const query = new URLSearchParams();
        for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, String(value));
        const response = await this.fetchImpl(`${domain}${apiPath}${query.size ? `?${query}` : ""}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
        let answer: { code?: number; msg?: string; data?: T };
        try {
            answer = (await response.json()) as typeof answer;
        } catch {
            throw new LarkError(`${apiPath}: HTTP ${response.status}`);
        }
        if (answer.code) throw new LarkError(`${apiPath}: ${answer.code} ${answer.msg || ""}`.trim());
        return (answer.data || {}) as T;
    }
}

export class LarkWorkspace {
    private chats = new Map<string, Chat>();
    private chatsAt = 0;

    constructor(
        readonly tenant: string,
        readonly state: LarkWorkspaceState,
        private readonly deps: { api: LarkApi; deliver: (account: ChatAccount, item: ChatItem) => void; log: (message: string) => void; now?: () => number },
    ) {
    }

    private now() {
        return (this.deps.now ?? Date.now)();
    }

    private async refresh(accounts: ChatAccount[]) {
        if (this.chats.size && this.now() - this.chatsAt < CHATS_EVERY_MS) {
            for (const chat of this.chats.values()) for (const user of chat.members) if (!accounts.some((account) => account.user === user)) chat.members.delete(user);
            return;
        }
        const found = new Map<string, Chat>();
        for (const account of accounts) {
            let page: string | undefined;
            for (let n = 0; n < 20; n++) {
                //-- types: the agent's direct chats too (Lark lists only groups without it; p2p needs the user's own token)
                const data = await this.deps.api.get<{ items?: { chat_id?: string; chat_mode?: string }[]; page_token?: string; has_more?: boolean }>(account.domain!, account.token, "/open-apis/im/v1/chats", {
                    page_size: 100,
                    page_token: page,
                    types: "p2p,group",
                });
                for (const item of data.items || []) {
                    if (!item.chat_id) continue;
                    const known = found.get(item.chat_id) || { mode: item.chat_mode || this.chats.get(item.chat_id)?.mode || "", members: new Set<string>() };
                    known.members.add(account.user);
                    found.set(item.chat_id, known);
                }
                page = data.page_token;
                if (!data.has_more || !page) break;
            }
        }
        //-- a chat's mode (p2p, group or topic) isn't in the list: asked once per chat
        for (const [chatId, chat] of found) {
            if (chat.mode) continue;
            const account = accounts.find((each) => chat.members.has(each.user))!;
            chat.mode = await this.deps.api.get<{ chat_mode?: string }>(account.domain!, account.token, `/open-apis/im/v1/chats/${chatId}`).then(
                (data) => data.chat_mode || "group",
                () => "group",
            );
        }
        //-- a chat first seen is read from now on (its history isn't news)
        for (const chatId of found.keys()) this.state.read[chatId] ??= this.now();
        this.chats = found;
        this.chatsAt = this.now();
        const counts: Record<string, number> = {};
        for (const chat of found.values()) counts[chat.mode] = (counts[chat.mode] || 0) + 1;
        this.deps.log(`lark ${this.tenant}: watching ${found.size} chat(s) for ${accounts.length} agent(s) ${JSON.stringify(counts)}`);
    }

    private noteThread(root: string, user: string) {
        const agents = this.state.threads[root] || [];
        if (!agents.includes(user)) agents.push(user);
        delete this.state.threads[root];
        this.state.threads[root] = agents;
        const roots = Object.keys(this.state.threads);
        for (const old of roots.slice(0, Math.max(0, roots.length - MAX_THREADS))) delete this.state.threads[old];
    }

    private handle(chatId: string, chat: Chat, message: LarkMessage, accounts: ChatAccount[]) {
        const sender = message.sender?.id || "";
        if (message.deleted || !sender) return;
        const mentioned = new Set(mentionIds(message));
        const direct = chat.mode === "p2p";
        const root = message.root_id || message.message_id;
        const inThread = new Set(message.root_id ? this.state.threads[message.root_id] || [] : []);
        const fromAgent = accounts.some((account) => account.user === sender);
        if (fromAgent && !direct) this.noteThread(root, sender);
        for (const account of accounts) {
            if (account.user === sender || !chat.members.has(account.user)) continue;
            //-- a direct message reaches the agent it is to, from a person or another agent (the runtime caps agents answering each
            //-- other there); elsewhere an agent's message reaches another agent only when it mentions it; in a thread, a message
            //-- that mentions only others is for them, not this agent
            const forIt = mentioned.has(account.user) || direct || (!fromAgent && !mentioned.size && inThread.has(account.user));
            if (!forIt) continue;
            const files = filesOf(message);
            this.deps.deliver(account, {
                id: `lark:${account.connector}:${chatId}:${message.message_id}`,
                provider: "lark",
                connector: account.connector,
                at: Number(message.create_time) || this.now(),
                account: account.user,
                mentions: [...mentioned],
                text: textOf(message),
                ...(files.length && { files }),
                place: { chatId, chatType: direct ? "p2p" : "group", messageId: message.message_id, ...(message.root_id && { rootId: message.root_id }), user: sender },
            });
            if (!direct) this.noteThread(root, account.user);
        }
    }

    async tick(accounts: ChatAccount[]) {
        if (!accounts.length) return;
        try {
            await this.refresh(accounts);
        } catch (error) {
            this.deps.log(`lark ${this.tenant}: chats not listed (${(error as Error).message})`);
            if (!this.chats.size) return;
        }
        for (const [chatId, chat] of this.chats) {
            const account = accounts.find((each) => chat.members.has(each.user));
            if (!account) continue;
            let since = this.state.read[chatId] ?? this.now();
            try {
                let page: string | undefined;
                for (let n = 0; n < 10; n++) {
                    //-- Lark filters by whole seconds: what was already seen is dropped below
                    const data = await this.deps.api.get<{ items?: LarkMessage[]; page_token?: string; has_more?: boolean }>(account.domain!, account.token, "/open-apis/im/v1/messages", {
                        container_id_type: "chat",
                        container_id: chatId,
                        start_time: Math.floor(since / 1000),
                        sort_type: "ByCreateTimeAsc",
                        page_size: 50,
                        page_token: page,
                    });
                    for (const message of data.items || []) {
                        const created = Number(message.create_time) || 0;
                        if (created <= since) continue;
                        this.handle(chatId, chat, message, accounts);
                        this.state.read[chatId] = since = created;
                    }
                    page = data.page_token;
                    if (!data.has_more || !page) break;
                }
            } catch (error) {
                this.deps.log(`lark ${this.tenant}: ${chatId} not read (${(error as Error).message.slice(0, 160)})`);
            }
        }
    }
}

//-- the channel adapter: one LarkWorkspace per group, its read positions in the watch state
export const larkChannel: Channel<LarkWorkspaceState> = {
    fresh: () => ({ read: {}, threads: {} }),
    open(deps) {
        const api = new LarkApi(deps.fetch);
        let watch: LarkWorkspace | undefined;
        return {
            provider: "lark",
            poll(accounts, state, deliver) {
                if (watch?.state !== state) watch = new LarkWorkspace(deps.name, state, { api, deliver, log: deps.log, now: deps.now });
                return watch.tick(accounts);
            },
        };
    },
    domain: (value) => /^https:\/\/open\.(larksuite\.com|feishu\.cn)$/i.test(value),
};
