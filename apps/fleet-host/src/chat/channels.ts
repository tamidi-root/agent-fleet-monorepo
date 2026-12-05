import { emailChannel } from "./email.js";
import { larkChannel } from "./lark.js";
import { slackChannel } from "./slack.js";
import type { ChatAccount, ChatItem } from "./store.js";

//-- The chat channels the machine's watch (watch.ts) polls. A channel is an adapter: one file that knows how to read a
//-- workspace (or mailbox) for this machine's agents, and one line in CHANNELS below.

export type Deliver = (account: ChatAccount, item: ChatItem) => void;

//-- One watch: a channel's adapter for one group of accounts (one company's app on one workspace, or one mailbox). Made
//-- once per group and kept while the group is, so it may hold what it learnt in memory (a conversation list, a
//-- connection); what must outlive the process goes in `state`.
export interface ChannelAdapter<State = unknown> {
    readonly provider: string;
    //-- read what is new for these accounts (the group's, newest registration per user) and hand each message to the
    //-- agents it is for. `state` is the group's saved state (read positions), changed in place and kept in
    //-- <root>/.chat-watch.json between ticks and processes.
    poll(accounts: ChatAccount[], state: State, deliver: Deliver): Promise<void>;
    //-- the group is gone, or the watch stops
    close?(): Promise<void> | void;
}

export interface ChannelDeps {
    //-- the workspace the group is on (for logs: the workspace, never the company)
    name: string;
    log: (message: string) => void;
    now?: () => number;
    fetch?: typeof fetch;
    //-- how often the watch ticks
    everyMs: number;
}

export interface Channel<State = unknown> {
    //-- a group first seen starts with this state
    fresh(): State;
    open(deps: ChannelDeps): ChannelAdapter<State>;
    //-- what else splits accounts into groups, beyond provider, company, connector and workspace (email: the mailbox)
    group?(account: ChatAccount): string;
    //-- the account's `domain`, when the channel takes one (none: it must be absent)
    domain?(value: string): boolean;
}

export const CHANNELS = {
    slack: slackChannel,
    lark: larkChannel,
    email: emailChannel(),
} satisfies Record<string, Channel>;

export type ChatProvider = keyof typeof CHANNELS;
export const isProvider = (value: unknown): value is ChatProvider => typeof value === "string" && Object.hasOwn(CHANNELS, value);
