import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Logger } from "../log.js";
import { listInstances } from "../state.js";
import { LarkApi, LarkWorkspace, type LarkWorkspaceState } from "./lark.js";
import { SlackApi, SlackWorkspace, type SlackWorkspaceState } from "./slack.js";
import { type ChatAccount, type ChatItem, ChatStore } from "./store.js";

//-- The machine's chat watch: one process on the machine (whichever computer's takes the lock) polls each Slack and Lark
//-- workspace that agents on this machine registered, for those agents only, and puts each message in the inbox of the
//-- computer whose agent it is for. Messages never leave the machine; the platform isn't in the path. Where each
//-- conversation was read up to is kept in <root>/.chat-watch.json, so the next holder of the lock (a restart, another
//-- computer's process) neither misses nor repeats a message.

export const WATCH_EVERY_MS = 15_000;
//-- a lock not touched for this long belongs to a process that is gone
const LOCK_STALE_MS = 90_000;

interface WatchState {
    slack: Record<string, SlackWorkspaceState>;
    lark: Record<string, LarkWorkspaceState>;
}

export const chatStore = (computerDir: string, tenant: string) => new ChatStore(path.join(computerDir, "chat"), tenant);

//-- A watch is one company's app on one workspace: Slack and Lark count rate limits per app and workspace, and an
//-- agent's token only ever reads for its own company's agents on the same connector
export const groupKey = (account: Pick<ChatAccount, "tenant" | "connector" | "provider" | "workspace">) =>
    [account.provider, account.tenant, account.connector, account.workspace].join("|");

export class ChatWatch {
    private timer?: NodeJS.Timeout;
    private running?: Promise<void>;
    private leading = false;
    private state?: WatchState;
    private readonly slack = new Map<string, SlackWorkspace>();
    private readonly lark = new Map<string, LarkWorkspace>();
    private readonly slackApi: SlackApi;
    private readonly larkApi: LarkApi;
    //-- this process's mark in the lock (not a pid: processes in containers can share one)
    private readonly id = randomBytes(8).toString("hex");

    constructor(
        private readonly deps: { root: string; log: Logger; fetch?: typeof fetch; now?: () => number; accounts?: () => ChatAccount[] },
    ) {
        this.slackApi = new SlackApi(deps.fetch);
        this.larkApi = new LarkApi(deps.fetch);
    }

    private get lockFile() {
        return path.join(this.deps.root, ".chat-watch.lock");
    }

    private get stateFile() {
        return path.join(this.deps.root, ".chat-watch.json");
    }

    private now() {
        return (this.deps.now ?? Date.now)();
    }

    //-- the lock is a file holding the holder's id, touched every tick
    private lead() {
        if (this.leading) {
            if (existsSync(this.lockFile) && readFileSync(this.lockFile, "utf8") === this.id) {
                const now = new Date(this.now());
                utimesSync(this.lockFile, now, now);
                return true;
            }
            this.leading = false;
            this.deps.log.info("chat watch: another process took it over");
            return false;
        }
        try {
            if (existsSync(this.lockFile) && this.now() - statSync(this.lockFile).mtimeMs > LOCK_STALE_MS) rmSync(this.lockFile, { force: true });
            const fd = openSync(this.lockFile, "wx", 0o600);
            writeFileSync(fd, this.id);
            closeSync(fd);
            this.leading = true;
            this.state = undefined;
            this.deps.log.info("chat watch: this process watches the machine's chats");
            return true;
        } catch {
            return false;
        }
    }

    private load(): WatchState {
        try {
            const saved = JSON.parse(readFileSync(this.stateFile, "utf8")) as Partial<WatchState>;
            return { slack: saved.slack || {}, lark: saved.lark || {} };
        } catch {
            return { slack: {}, lark: {} };
        }
    }

    private save() {
        const temp = `${this.stateFile}.${process.pid}.tmp`;
        writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 });
        renameSync(temp, this.stateFile);
    }

    //-- every computer's registered accounts on this machine (not one being removed)
    private accounts(): ChatAccount[] {
        if (this.deps.accounts) return this.deps.accounts();
        return listInstances(undefined, this.deps.root)
            .filter((instance) => !instance.isRemoved())
            .flatMap((instance) => {
                const tenant = (() => {
                    try {
                        return instance.readConfig().tenantKey?.fingerprint;
                    } catch {
                        return undefined;
                    }
                })();
                return tenant ? chatStore(instance.dir, tenant).accounts(this.now()) : [];
            });
    }

    private deliver(account: ChatAccount, item: ChatItem) {
        try {
            account.store.put(account.agentId, item);
        } catch (error) {
            this.deps.log.warn(`chat watch: a message for agent ${account.agentId} not kept (${(error as Error).message})`);
        }
    }

    async tick() {
        if (!this.lead()) return;
        this.state ??= this.load();
        const accounts = this.accounts();
        const log = (message: string) => this.deps.log.info(`chat watch: ${message}`);
        const deliver = (account: ChatAccount, item: ChatItem) => this.deliver(account, item);

        const groups = new Map<string, ChatAccount[]>();
        for (const account of accounts) {
            const key = groupKey(account);
            //-- one account per agent and workspace (the newest registration)
            const group = (groups.get(key) || []).filter((each) => each.user !== account.user);
            groups.set(key, [...group, account]);
        }
        for (const [key, members] of groups) {
            const { provider, workspace } = members[0];
            //-- logs name the workspace, not the company
            if (provider === "slack") {
                let watch = this.slack.get(key);
                if (!watch) {
                    this.state.slack[key] ??= { read: {}, threads: {} };
                    watch = new SlackWorkspace(workspace, this.state.slack[key], { api: this.slackApi, deliver, log, now: this.deps.now });
                    this.slack.set(key, watch);
                }
                await watch.tick(members, WATCH_EVERY_MS).catch((error: Error) => log(`slack ${workspace}: ${error.message}`));
            } else {
                let watch = this.lark.get(key);
                if (!watch) {
                    this.state.lark[key] ??= { read: {}, threads: {} };
                    watch = new LarkWorkspace(workspace, this.state.lark[key], { api: this.larkApi, deliver, log, now: this.deps.now });
                    this.lark.set(key, watch);
                }
                await watch.tick(members).catch((error: Error) => log(`lark ${workspace}: ${error.message}`));
            }
        }
        //-- a group no agent here is in any more: no watch (its bookmarks stay, for when one comes back)
        for (const key of this.slack.keys()) if (!groups.has(key)) this.slack.delete(key);
        for (const key of this.lark.keys()) if (!groups.has(key)) this.lark.delete(key);
        this.save();
    }

    start() {
        const loop = () => {
            this.running = this.tick()
                .catch((error: Error) => this.deps.log.warn(`chat watch: ${error.message}`))
                .finally(() => {
                    this.running = undefined;
                    if (this.timer !== undefined) this.timer = setTimeout(loop, WATCH_EVERY_MS);
                });
        };
        this.timer = setTimeout(loop, 1_000);
    }

    async stop() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        await this.running;
        if (this.leading && existsSync(this.lockFile) && readFileSync(this.lockFile, "utf8") === this.id) rmSync(this.lockFile, { force: true });
        this.leading = false;
    }
}
