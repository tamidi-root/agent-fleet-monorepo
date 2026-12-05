import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Logger } from "../log.js";
import { listInstances } from "../state.js";
import { CHANNELS, type Channel, type ChannelAdapter, type ChatProvider } from "./channels.js";
import { type ChatAccount, type ChatItem, ChatStore } from "./store.js";

//-- The machine's chat watch: one process on the machine (whichever computer's takes the lock) polls each workspace (or
//-- mailbox) of each channel (channels.ts) that agents on this machine registered, for those agents only, and puts each message in the inbox of the
//-- computer whose agent it is for. Messages never leave the machine; the platform isn't in the path. Where each
//-- conversation was read up to is kept in <root>/.chat-watch.json, so the next holder of the lock (a restart, another
//-- computer's process) neither misses nor repeats a message.

export const WATCH_EVERY_MS = 15_000;
//-- a lock not touched for this long belongs to a process that is gone
const LOCK_STALE_MS = 90_000;

//-- per channel, each group's state (read positions), by group key
type WatchState = Record<string, Record<string, unknown>>;

type Channels = Partial<Record<ChatProvider, Channel>>;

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
    //-- one adapter per group, by group key
    private readonly watches = new Map<string, ChannelAdapter>();
    private readonly channels: Channels;
    //-- this process's mark in the lock (not a pid: processes in containers can share one)
    private readonly id = randomBytes(8).toString("hex");

    constructor(
        private readonly deps: { root: string; log: Logger; fetch?: typeof fetch; now?: () => number; accounts?: () => ChatAccount[]; channels?: Channels },
    ) {
        this.channels = deps.channels ?? CHANNELS;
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
            this.closeAll();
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
            this.closeAll();
            this.deps.log.info("chat watch: this process watches the machine's chats");
            return true;
        } catch {
            return false;
        }
    }

    private load(): WatchState {
        const state: WatchState = {};
        let saved: unknown;
        try {
            saved = JSON.parse(readFileSync(this.stateFile, "utf8"));
        } catch {
            saved = undefined;
        }
        //-- a channel no longer known keeps its state too, for a later version that knows it again
        if (saved && typeof saved === "object") for (const [provider, groups] of Object.entries(saved)) if (groups && typeof groups === "object") state[provider] = { ...groups };
        for (const provider of Object.keys(this.channels)) state[provider] ??= {};
        return state;
    }

    private close(key: string) {
        const watch = this.watches.get(key);
        this.watches.delete(key);
        try {
            void Promise.resolve(watch?.close?.()).catch(() => undefined);
        } catch {
            //-- a watch that can't close cleanly is dropped all the same
        }
    }

    private closeAll() {
        for (const key of [...this.watches.keys()]) this.close(key);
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

        const groups = new Map<string, { channel: Channel; members: ChatAccount[] }>();
        for (const account of accounts) {
            const channel = this.channels[account.provider];
            if (!channel) continue;
            const extra = channel.group?.(account);
            const key = extra === undefined ? groupKey(account) : `${groupKey(account)}|${extra}`;
            //-- one account per agent and workspace (the newest registration)
            const members = (groups.get(key)?.members || []).filter((each) => each.user !== account.user);
            groups.set(key, { channel, members: [...members, account] });
        }
        for (const [key, { channel, members }] of groups) {
            const { provider, workspace } = members[0];
            const saved = (this.state[provider] ??= {});
            saved[key] ??= channel.fresh();
            let watch = this.watches.get(key);
            if (!watch) {
                //-- logs name the workspace, not the company
                watch = channel.open({ name: workspace, log, now: this.deps.now, fetch: this.deps.fetch, everyMs: WATCH_EVERY_MS });
                this.watches.set(key, watch);
            }
            await watch.poll(members, saved[key], deliver).catch((error: Error) => log(`${provider} ${workspace}: ${error.message}`));
        }
        //-- a group no agent here is in any more: no watch (its bookmarks stay, for when one comes back)
        for (const key of [...this.watches.keys()]) if (!groups.has(key)) this.close(key);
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
        this.closeAll();
        if (this.leading && existsSync(this.lockFile) && readFileSync(this.lockFile, "utf8") === this.id) rmSync(this.lockFile, { force: true });
        this.leading = false;
    }
}
