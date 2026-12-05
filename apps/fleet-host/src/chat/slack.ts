import type { Channel } from "./channels.js";
import type { ChatAccount, ChatItem } from "./store.js";

//-- One Slack workspace's watch on this machine: the conversations its agents here are in, read once each with one of
//-- their own user tokens, and each new message handed to the agents it is for (a direct message to them, a mention of
//-- them, or a reply in a thread they are in). Slack counts its rate limits per method and workspace across all of the
//-- company's agents (docs.slack.dev/apis/web-api/rate-limits), so this machine reads at most READS_PER_MIN
//-- conversations and as many threads a minute, direct messages first, and stops a method for as long as a 429 says.

export const READS_PER_MIN = 20;
const CONVERSATIONS_EVERY_MS = 2 * 60_000;
//-- a thread is read for replies while it has had a message this recently
const THREAD_ACTIVE_MS = 3 * 24 * 60 * 60_000;
const MAX_THREADS = 500;
//-- a channel waits this much longer than a direct message for its turn
const CHANNEL_DELAY_MS = 45_000;
//-- plain messages, and the kinds that still carry what a person said (a file with a comment, a reply sent to the channel)
const SAID = new Set([undefined, "file_share", "thread_broadcast"]);
const MENTION = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g;
//-- A mention inside a thread no agent here is in: the history shows only a thread's first message, so each agent also
//-- searches for its mentions this often (search.messages has its own, smaller limit)
const SEARCH_EVERY_MS = 60_000;
//-- search's index lags a little behind new messages: each search looks back this far, and remembers what it handed on
const SEARCH_OVERLAP_S = 300;
const SEARCH_SEEN = 200;
//-- newest first, a full page at a time (Slack's most); another page only while a whole page is still in the look-back
const SEARCH_PAGE = 100;
const SEARCH_PAGES = 3;

export class SlackError extends Error {}
export class SlackRateLimited extends SlackError {
    constructor(
        readonly method: string,
        readonly retryAfterS: number,
    ) {
        super(`${method}: rate limited for ${retryAfterS}s`);
    }
}

export type Fetch = typeof fetch;

interface SlackMessage {
    ts: string;
    user?: string;
    text?: string;
    subtype?: string;
    thread_ts?: string;
    files?: { name?: string }[];
}

interface SearchMatch {
    ts?: string;
    user?: string;
    text?: string;
    permalink?: string;
    thread_ts?: string;
    channel?: { id?: string; is_im?: boolean; is_mpim?: boolean; is_private?: boolean };
    files?: { name?: string }[];
}

interface Conversation {
    type: "im" | "mpim" | "channel" | "group";
    //-- this machine's agents in it, by Slack member id
    members: Set<string>;
    readAt: number;
}

export interface SlackWorkspaceState {
    //-- where each conversation was read up to (a message ts)
    read: Record<string, string>;
    //-- "channel:threadTs" → the thread's last ts read, when it last had a message, and the agents here in it
    threads: Record<string, { read: string; activeAt: number; agents: string[]; readAt?: number }>;
    //-- each agent's mention search: when it last ran, the newest ts it saw, and what it handed on lately
    searched?: Record<string, { at: number; ts: string; seen: string[] }>;
}

//-- the thread a search match is a reply in (search names it only in the permalink); undefined for a channel message
export const threadOfMatch = (match: SearchMatch) => {
    if (match.thread_ts && match.thread_ts !== match.ts) return match.thread_ts;
    try {
        const thread = match.permalink ? new URL(match.permalink).searchParams.get("thread_ts") : null;
        return thread && thread !== match.ts ? thread : undefined;
    } catch {
        return undefined;
    }
};

export const mentionsOf = (text: string) => [...text.matchAll(MENTION)].map((match) => match[1]);

export class SlackApi {
    constructor(private readonly fetchImpl: Fetch = fetch) {}

    async call<T>(method: string, token: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
        const body = new URLSearchParams();
        for (const [key, value] of Object.entries(params)) if (value !== undefined) body.set(key, String(value));
        const response = await this.fetchImpl(`https://slack.com/api/${method}`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded" },
            body,
            signal: AbortSignal.timeout(20_000),
        });
        if (response.status === 429) throw new SlackRateLimited(method, Number(response.headers.get("retry-after")) || 60);
        const answer = (await response.json()) as { ok?: boolean; error?: string; needed?: string } & T;
        if (!answer.ok) {
            if (answer.error === "ratelimited") throw new SlackRateLimited(method, Number(response.headers.get("retry-after")) || 60);
            throw new SlackError(`${method}: ${answer.error || "failed"}${answer.needed ? ` (needs the user scope ${answer.needed})` : ""}`);
        }
        return answer;
    }
}

export class SlackWorkspace {
    private conversations = new Map<string, Conversation>();
    private conversationsAt = 0;
    private pausedUntil: Record<string, number> = {};

    constructor(
        readonly team: string,
        readonly state: SlackWorkspaceState,
        private readonly deps: { api: SlackApi; deliver: (account: ChatAccount, item: ChatItem) => void; log: (message: string) => void; now?: () => number },
    ) {}

    private now() {
        return (this.deps.now ?? Date.now)();
    }

    private paused(method: string) {
        return (this.pausedUntil[method] || 0) > this.now();
    }

    //-- the conversations of each agent here (users.conversations is per user), refreshed every few minutes
    private async refresh(accounts: ChatAccount[]) {
        if (this.conversations.size && this.now() - this.conversationsAt < CONVERSATIONS_EVERY_MS) {
            for (const conversation of this.conversations.values()) for (const user of conversation.members) if (!accounts.some((account) => account.user === user)) conversation.members.delete(user);
            return;
        }
        const found = new Map<string, Conversation>();
        for (const account of accounts) {
            let cursor: string | undefined;
            for (let page = 0; page < 20; page++) {
                const answer = await this.call<{ channels?: { id: string; is_im?: boolean; is_mpim?: boolean; is_private?: boolean }[]; response_metadata?: { next_cursor?: string } }>("users.conversations", account.token, {
                    types: "public_channel,private_channel,mpim,im",
                    exclude_archived: true,
                    limit: 200,
                    cursor,
                });
                for (const channel of answer.channels || []) {
                    const known = found.get(channel.id) || { type: channel.is_im ? "im" : channel.is_mpim ? "mpim" : channel.is_private ? "group" : "channel", members: new Set<string>(), readAt: this.conversations.get(channel.id)?.readAt || 0 };
                    known.members.add(account.user);
                    found.set(channel.id, known);
                }
                cursor = answer.response_metadata?.next_cursor || undefined;
                if (!cursor) break;
            }
        }
        //-- a conversation first seen is read from now on (its history isn't news)
        for (const channel of found.keys()) this.state.read[channel] ??= (this.now() / 1000).toFixed(6);
        this.conversations = found;
        this.conversationsAt = this.now();
        const counts: Record<string, number> = {};
        for (const conversation of found.values()) counts[conversation.type] = (counts[conversation.type] || 0) + 1;
        this.deps.log(`slack ${this.team}: watching ${found.size} conversation(s) for ${accounts.length} agent(s) ${JSON.stringify(counts)}`);
    }

    private async call<T>(method: string, token: string, params: Record<string, string | number | boolean | undefined>) {
        try {
            return await this.deps.api.call<T>(method, token, params);
        } catch (error) {
            if (error instanceof SlackRateLimited) {
                this.pausedUntil[method] = this.now() + error.retryAfterS * 1000;
                this.deps.log(`slack ${this.team}: ${error.message}`);
            }
            throw error;
        }
    }

    private noteThread(channel: string, threadTs: string, user: string, at: number) {
        const key = `${channel}:${threadTs}`;
        const thread = this.state.threads[key] || { read: threadTs, activeAt: at, agents: [] };
        if (!thread.agents.includes(user)) thread.agents.push(user);
        thread.activeAt = Math.max(thread.activeAt, at);
        this.state.threads[key] = thread;
    }

    //-- who of this machine's agents a message is for, and the threads it makes theirs
    private handle(channel: string, conversation: Conversation, message: SlackMessage, accounts: ChatAccount[]) {
        if (!SAID.has(message.subtype) || !message.user) return;
        const at = Math.round(Number(message.ts) * 1000);
        const thread = message.thread_ts && message.thread_ts !== message.ts ? message.thread_ts : undefined;
        const text = message.text || "";
        const mentioned = new Set(mentionsOf(text));
        const direct = conversation.type === "im" || conversation.type === "mpim";
        const inThread = new Set(thread ? this.state.threads[`${channel}:${thread}`]?.agents || [] : []);
        const fromAgent = accounts.some((account) => account.user === message.user);
        //-- an agent's own message: the thread it starts or is in becomes one of its threads
        if (fromAgent && !direct) this.noteThread(channel, thread || message.ts, message.user, at);
        for (const account of accounts) {
            if (account.user === message.user || !conversation.members.has(account.user)) continue;
            //-- a direct message reaches the agent it is to, from a person or another agent (the runtime caps agents answering each
            //-- other there); in a channel, an agent's message reaches another agent only when it mentions it (agents don't answer
            //-- each other's every word); in a thread or a group DM, a message that mentions only others is for them, not this agent
            const forIt = mentioned.has(account.user) || conversation.type === "im" || (!mentioned.size && (direct || (!fromAgent && inThread.has(account.user))));
            if (!forIt) continue;
            this.deps.deliver(account, this.item(account, channel, conversation.type, { ...message, user: message.user }, thread, [...mentioned]));
            if (!direct) this.noteThread(channel, thread || message.ts, account.user, at);
        }
    }

    private item(account: ChatAccount, channel: string, type: string, message: SlackMessage & { user: string }, thread: string | undefined, mentions: string[]): ChatItem {
        return {
            id: `slack:${account.connector}:${channel}:${message.ts}`,
            provider: "slack",
            connector: account.connector,
            at: Math.round(Number(message.ts) * 1000),
            account: account.user,
            mentions,
            text: message.text || "",
            ...(message.files?.length && { files: message.files.map((file) => file.name || "file") }),
            place: { channel, channelType: type, ts: message.ts, ...(thread && { threadTs: thread }), user: message.user },
        };
    }

    //-- each agent's mentions in threads no agent here is in yet: handed on, and the thread becomes one of its threads (its
    //-- replies are then read like any of its threads). A channel message, or a reply in a thread already read here, is
    //-- left to the history and the thread reads.
    private async search(accounts: ChatAccount[]) {
        const searched = (this.state.searched ??= {});
        for (const account of accounts) {
            if (this.paused("search.messages")) return;
            const now = this.now();
            const mark = (searched[account.user] ??= { at: 0, ts: (now / 1000).toFixed(6), seen: [] });
            if (now - mark.at < SEARCH_EVERY_MS) continue;
            mark.at = now;
            const since = Number(mark.ts) - SEARCH_OVERLAP_S;
            const matches: SearchMatch[] = [];
            try {
                for (let page = 1; page <= SEARCH_PAGES; page++) {
                    const answer = await this.call<{ messages?: { matches?: SearchMatch[] } }>("search.messages", account.token, {
                        query: `<@${account.user}>`,
                        sort: "timestamp",
                        sort_dir: "desc",
                        count: SEARCH_PAGE,
                        page,
                    });
                    const found = answer.messages?.matches || [];
                    matches.push(...found);
                    if (found.length < SEARCH_PAGE || Number(found[found.length - 1].ts) <= since) break;
                    if (page === SEARCH_PAGES) this.deps.log(`slack ${this.team}: more mentions of ${account.user} than ${SEARCH_PAGE * SEARCH_PAGES} in a few minutes: older ones not searched`);
                }
            } catch (error) {
                if (!(error instanceof SlackRateLimited)) this.deps.log(`slack ${this.team}: mentions of ${account.user} not searched (${(error as Error).message})`);
                if (!matches.length) continue;
            }
            let found = 0;
            for (const match of [...matches].reverse()) {
                const channel = match.channel?.id;
                if (!match.ts || !channel || !match.user || Number(match.ts) <= since) continue;
                if (Number(match.ts) > Number(mark.ts)) mark.ts = match.ts;
                const key = `${channel}:${match.ts}`;
                const thread = threadOfMatch(match);
                const mentions = mentionsOf(match.text || "");
                if (mark.seen.includes(key) || !thread || match.user === account.user || !mentions.includes(account.user)) continue;
                //-- a thread an agent here is in is read anyway: its replies reach whoever they mention
                if (this.state.threads[`${channel}:${thread}`]) continue;
                const type = this.conversations.get(channel)?.type || (match.channel?.is_im ? "im" : match.channel?.is_mpim ? "mpim" : match.channel?.is_private ? "group" : "channel");
                this.deps.deliver(account, this.item(account, channel, type, { ...match, ts: match.ts, user: match.user }, thread, mentions));
                const at = Math.round(Number(match.ts) * 1000);
                this.noteThread(channel, thread, account.user, at);
                //-- new to this machine: read from this reply on
                this.state.threads[`${channel}:${thread}`].read = match.ts;
                mark.seen = [...mark.seen, key].slice(-SEARCH_SEEN);
                found++;
            }
            if (found) this.deps.log(`slack ${this.team}: ${found} mention(s) of ${account.user} in a thread found by search`);
        }
    }

    private tokenFor(conversation: Conversation, accounts: ChatAccount[]) {
        return accounts.find((account) => conversation.members.has(account.user))?.token;
    }

    async tick(accounts: ChatAccount[], everyMs: number) {
        if (!accounts.length) return;
        if (!this.paused("users.conversations")) await this.refresh(accounts).catch((error: Error) => this.deps.log(`slack ${this.team}: conversations not listed (${error.message})`));
        const perTick = Math.max(1, Math.floor((READS_PER_MIN * everyMs) / 60_000));

        //-- new messages: direct conversations first, then the longest unread
        if (!this.paused("conversations.history")) {
            const due = [...this.conversations]
                .filter(([, conversation]) => conversation.members.size)
                .sort(([, a], [, b]) => a.readAt + (a.type === "im" || a.type === "mpim" ? 0 : CHANNEL_DELAY_MS) - (b.readAt + (b.type === "im" || b.type === "mpim" ? 0 : CHANNEL_DELAY_MS)))
                .slice(0, perTick);
            for (const [channel, conversation] of due) {
                const token = this.tokenFor(conversation, accounts);
                if (!token) continue;
                const oldest = this.state.read[channel] ?? (this.now() / 1000).toFixed(6);
                try {
                    const answer = await this.call<{ messages?: SlackMessage[] }>("conversations.history", token, { channel, oldest, limit: 200 });
                    conversation.readAt = this.now();
                    for (const message of [...(answer.messages || [])].reverse()) {
                        if (Number(message.ts) <= Number(oldest)) continue;
                        this.handle(channel, conversation, message, accounts);
                        this.state.read[channel] = message.ts;
                    }
                    this.state.read[channel] ??= oldest;
                } catch (error) {
                    conversation.readAt = this.now();
                    if (error instanceof SlackRateLimited) break;
                    this.deps.log(`slack ${this.team}: ${channel} not read (${(error as Error).message})`);
                }
            }
        }

        await this.search(accounts);

        //-- replies in the threads this machine's agents are in (the history shows only a thread's first message)
        const now = this.now();
        for (const [key, thread] of Object.entries(this.state.threads)) if (now - thread.activeAt > THREAD_ACTIVE_MS) delete this.state.threads[key];
        const kept = Object.entries(this.state.threads).sort(([, a], [, b]) => b.activeAt - a.activeAt);
        for (const [key] of kept.slice(MAX_THREADS)) delete this.state.threads[key];
        if (this.paused("conversations.replies")) return;
        const threads = kept
            .slice(0, MAX_THREADS)
            .filter(([key]) => this.conversations.has(key.split(":")[0]))
            .sort(([, a], [, b]) => (a.readAt || 0) - (b.readAt || 0))
            .slice(0, perTick);
        for (const [key, thread] of threads) {
            const [channel, threadTs] = key.split(":");
            const conversation = this.conversations.get(channel)!;
            const token = this.tokenFor(conversation, accounts);
            if (!token) continue;
            try {
                const answer = await this.call<{ messages?: SlackMessage[] }>("conversations.replies", token, { channel, ts: threadTs, oldest: thread.read, limit: 200 });
                thread.readAt = this.now();
                for (const message of answer.messages || []) {
                    if (Number(message.ts) <= Number(thread.read) || message.ts === threadTs) continue;
                    //-- one sent to the channel too was already read from the history
                    if (message.subtype !== "thread_broadcast") this.handle(channel, conversation, { ...message, thread_ts: threadTs }, accounts);
                    thread.read = message.ts;
                    thread.activeAt = Math.max(thread.activeAt, Math.round(Number(message.ts) * 1000));
                }
            } catch (error) {
                thread.readAt = this.now();
                if (error instanceof SlackRateLimited) break;
                this.deps.log(`slack ${this.team}: thread ${key} not read (${(error as Error).message})`);
            }
        }
    }
}

//-- the channel adapter: one SlackWorkspace per group, its read positions in the watch state
export const slackChannel: Channel<SlackWorkspaceState> = {
    fresh: () => ({ read: {}, threads: {} }),
    open(deps) {
        const api = new SlackApi(deps.fetch);
        let watch: SlackWorkspace | undefined;
        return {
            provider: "slack",
            poll(accounts, state, deliver) {
                if (watch?.state !== state) watch = new SlackWorkspace(deps.name, state, { api, deliver, log: deps.log, now: deps.now });
                return watch.tick(accounts, deps.everyMs);
            },
        };
    },
};
