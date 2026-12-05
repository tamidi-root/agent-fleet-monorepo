import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { CHANNELS, type ChatProvider, isProvider } from "./channels.js";

//-- What a computer keeps for the machine's chat watch (watch.ts), in <computer>/chat/:
//--   accounts/<agentId>.json   the chat accounts its agent registered over the key socket (provider, workspace, the
//--                             agent's own user id and token): what the watch polls, and for whom
//--   inbox/<agentId>/*.json    the messages the watch found for that agent, one file each, until the agent answers
//-- One file per message, written whole (a temporary file renamed): the watch (whichever computer's process runs it)
//-- only adds, the agent's own process only removes, so they never write the same file.

export type { ChatProvider };

//-- an agent's account on a chat workspace, as its runtime registers it
export interface ChatAccountBody {
    provider: ChatProvider;
    //-- the agent's connector it is on: each is its own app, so its own rate limits and its own read position
    connector: string;
    //-- the workspace: Slack's team id, Lark's tenant key, the mailbox address's domain
    workspace: string;
    //-- the agent's own user id there (Slack member id, Lark open_id, its mailbox address)
    user: string;
    //-- Slack and Lark: the agent's user token; email: the mailbox password
    token: string;
    //-- Lark: the Open API domain (open.larksuite.com or open.feishu.cn); email: the IMAP host (TLS), as host or host:port
    domain?: string;
}

export interface ChatAccount extends ChatAccountBody {
    //-- the computer's company (its pinned company key's fingerprint, from its own config): never grouped across companies
    tenant: string;
    agentId: string;
    store: ChatStore;
    updatedAt: number;
}

//-- a message for an agent: where it was said, who said it, what (text and file names only)
export interface ChatItem {
    id: string;
    provider: ChatProvider;
    connector: string;
    at: number;
    account: string;
    mentions: string[];
    text: string;
    files?: string[];
    place: Record<string, string>;
    tries?: number;
}

//-- an account not registered again within this long is left out (its agent stopped, or it isn't signed in any more)
export const ACCOUNT_STALE_MS = 30 * 60_000;
export const MAX_TRIES = 3;

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const writeWhole = (file: string, value: unknown) => {
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    renameSync(temp, file);
};

const readJson = <T>(file: string): T | undefined => {
    try {
        return JSON.parse(readFileSync(file, "utf8")) as T;
    } catch {
        return undefined;
    }
};

const isAccountBody = (value: unknown): value is ChatAccountBody => {
    if (!value || typeof value !== "object") return false;
    const item = value as Record<string, unknown>;
    return (
        isProvider(item.provider) &&
        typeof item.connector === "string" &&
        SAFE_ID.test(item.connector) &&
        typeof item.workspace === "string" &&
        !!item.workspace &&
        typeof item.user === "string" &&
        !!item.user &&
        typeof item.token === "string" &&
        !!item.token &&
        (item.domain === undefined || (typeof item.domain === "string" && !!CHANNELS[item.provider].domain?.(item.domain)))
    );
};

export class ChatStore {
    constructor(
        readonly dir: string,
        readonly tenant: string,
    ) {}

    private accountFile(agentId: string) {
        if (!SAFE_ID.test(agentId)) throw new Error("Not an agent id");
        return path.join(this.dir, "accounts", `${agentId}.json`);
    }

    private inboxDir(agentId: string) {
        if (!SAFE_ID.test(agentId)) throw new Error("Not an agent id");
        return path.join(this.dir, "inbox", agentId);
    }

    //-- the agent's accounts, all of them each time (none: it is on no chat any more)
    register(agentId: string, accounts: unknown) {
        if (!Array.isArray(accounts) || !accounts.every(isAccountBody)) throw new Error(`Each account needs a provider (${Object.keys(CHANNELS).join(", ")}), connector, workspace, user and token`);
        const file = this.accountFile(agentId);
        if (!accounts.length) return void rmSync(file, { force: true });
        mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        writeWhole(file, { updatedAt: Date.now(), accounts: accounts.map(({ provider, connector, workspace, user, token, domain }) => ({ provider, connector, workspace, user, token, ...(domain && { domain }) })) });
    }

    //-- the agent left this computer: its accounts and what waited for it
    forget(agentId: string) {
        rmSync(this.accountFile(agentId), { force: true });
        rmSync(this.inboxDir(agentId), { recursive: true, force: true });
    }

    accounts(now = Date.now()): ChatAccount[] {
        const dir = path.join(this.dir, "accounts");
        if (!existsSync(dir)) return [];
        const out: ChatAccount[] = [];
        for (const entry of readdirSync(dir)) {
            if (!entry.endsWith(".json")) continue;
            const saved = readJson<{ updatedAt: number; accounts: ChatAccountBody[] }>(path.join(dir, entry));
            if (!saved || now - saved.updatedAt > ACCOUNT_STALE_MS) continue;
            const agentId = entry.slice(0, -".json".length);
            for (const account of saved.accounts || []) if (isAccountBody(account)) out.push({ ...account, tenant: this.tenant, agentId, store: this, updatedAt: saved.updatedAt });
        }
        return out;
    }

    private itemFile(agentId: string, item: Pick<ChatItem, "id" | "at">) {
        const key = createHash("sha256").update(item.id).digest("hex").slice(0, 24);
        return path.join(this.inboxDir(agentId), `${String(item.at).padStart(15, "0")}-${key}.json`);
    }

    //-- once: a message already waiting isn't added again
    put(agentId: string, item: ChatItem) {
        const file = this.itemFile(agentId, item);
        if (existsSync(file)) return;
        mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        writeWhole(file, item);
    }

    //-- oldest first
    items(agentId: string): ChatItem[] {
        const dir = this.inboxDir(agentId);
        if (!existsSync(dir)) return [];
        return readdirSync(dir)
            .filter((entry) => entry.endsWith(".json"))
            .sort()
            .map((entry) => readJson<ChatItem>(path.join(dir, entry)))
            .filter((item): item is ChatItem => !!item);
    }

    private find(agentId: string, id: string) {
        const item = this.items(agentId).find((each) => each.id === id);
        return item && this.itemFile(agentId, item);
    }

    done(agentId: string, id: string) {
        const file = this.find(agentId, id);
        if (file) rmSync(file, { force: true });
    }

    //-- one more failed try; dropped after MAX_TRIES. The tries so far.
    failed(agentId: string, id: string) {
        const file = this.find(agentId, id);
        const item = file && readJson<ChatItem>(file);
        if (!file || !item) return 0;
        const tries = (item.tries || 0) + 1;
        if (tries >= MAX_TRIES) rmSync(file, { force: true });
        else writeWhole(file, { ...item, tries });
        return tries;
    }
}
