import type { Readable } from "node:stream";

import { ImapFlow } from "imapflow";
import type { FetchMessageObject, FetchQueryObject, MessageAddressObject, MessageStructureObject } from "imapflow";

import type { Channel, ChannelAdapter, ChannelDeps, Deliver } from "./channels.js";
import type { ChatAccount, ChatItem } from "./store.js";

//-- An agent's own mailbox as a chat channel: its INBOX read over IMAP (TLS) with the mailbox password the runtime
//-- registered, and each new mail to the agent (its address in To or Cc) handed to it. Mail from machines (auto-replies,
//-- lists, bounces) is left. Only what the mail says is queued; whether its sender is who it claims (DKIM) is the
//-- runtime's to judge, from the message it fetches again by UID.

const FOLDER = "INBOX";
//-- the same limit as the runtime's mail.BODY_MAX
export const BODY_MAX = 20_000;
//-- a body part is read up to this much (a long HTML mail is mostly markup)
const PART_MAX = 512 * 1024;
const NEW_PER_TICK = 200;
const HEADERS = ["auto-submitted", "precedence", "list-id", "references", "in-reply-to"];
const MACHINE_SENDER = /^(mailer-daemon|postmaster|no-?reply)\b/i;

//-- the part of an IMAP client this uses (ImapFlow has it): injectable, so tests use a fake
export interface MailClient {
    readonly usable: boolean;
    connect(): Promise<void>;
    logout(): Promise<void>;
    close(): void;
    getMailboxLock(path: string): Promise<{ release(): void }>;
    status(path: string, query: { uidNext: true; uidValidity: true }): Promise<{ uidNext?: number; uidValidity?: bigint } | false>;
    fetchAll(range: string, query: FetchQueryObject, options: { uid: true }): Promise<FetchMessageObject[]>;
    download(range: string, part: string, options: { uid: true; maxBytes: number }): Promise<{ content?: Readable }>;
}

export type MailConnect = (login: { host: string; port: number; user: string; pass: string }) => MailClient;

export const imapConnect: MailConnect = ({ host, port, user, pass }) => {
    const client = new ImapFlow({ host, port, secure: true, auth: { user, pass }, logger: false });
    //-- a dropped connection is noticed on the next poll (`usable`); unhandled it would end the process
    client.on("error", () => undefined);
    return client;
};

export interface EmailMailboxState {
    //-- the last UID seen in INBOX, and the UIDVALIDITY it belongs to (another one: UIDs were renumbered)
    uid?: number;
    validity?: string;
}

//-- "host" or "host:port" (993 by default)
export const imapServer = (domain: string) => {
    const [host, port] = domain.split(":");
    return { host, port: port ? Number(port) : 993 };
};

const addressOf = (entry?: MessageAddressObject) => (entry?.address || "").trim().toLowerCase();

//-- the named headers asked for, unfolded, by lowercase name (the first of each)
export const parseHeaders = (raw?: Buffer) => {
    const out: Record<string, string> = {};
    const text = (raw?.toString("utf8") || "").replace(/\r?\n[ \t]+/g, " ");
    for (const line of text.split(/\r?\n/)) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        const name = line.slice(0, colon).trim().toLowerCase();
        out[name] ??= line.slice(colon + 1).trim();
    }
    return out;
};

//-- mail a machine sent, or sent to a list: never a request to the agent
export const isMachineMail = (headers: Record<string, string>, from: string) => {
    const auto = (headers["auto-submitted"] || "").split(";")[0].trim().toLowerCase();
    if (auto && auto !== "no") return true;
    if (/^(bulk|list|junk)$/i.test((headers.precedence || "").trim())) return true;
    if (headers["list-id"] !== undefined) return true;
    return MACHINE_SENDER.test(from.split("@")[0]);
};

const leaves = (node: MessageStructureObject, out: MessageStructureObject[] = []) => {
    if (node.type.toLowerCase().startsWith("multipart/")) for (const child of node.childNodes || []) leaves(child, out);
    else out.push(node);
    return out;
};

const fileName = (node: MessageStructureObject) => node.dispositionParameters?.filename || node.parameters?.name || "";

//-- the text part (text/plain first, else text/html) and the attachments' names
export const partsOf = (structure?: MessageStructureObject) => {
    if (!structure) return { files: [] as string[] };
    const all = leaves(structure);
    const isAttachment = (node: MessageStructureObject) => node.disposition?.toLowerCase() === "attachment" || (!!fileName(node) && !node.type.toLowerCase().startsWith("text/"));
    const body = all.find((node) => node.type.toLowerCase() === "text/plain" && !isAttachment(node)) || all.find((node) => node.type.toLowerCase() === "text/html" && !isAttachment(node));
    const files = all.filter((node) => node !== body && isAttachment(node)).map((node) => fileName(node) || node.type);
    //-- a message that isn't multipart has its one part numbered 1
    return { body: body && { part: body.part || "1", html: body.type.toLowerCase() === "text/html" }, files };
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export const htmlToText = (html: string) =>
    html
        .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, "\n")
        .replace(/<[^>]*>/g, "")
        .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, entity: string) => {
            if (entity[0] !== "#") return ENTITIES[entity.toLowerCase()] ?? whole;
            const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
        })
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

const readAll = async (stream: Readable) => {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array));
    return Buffer.concat(chunks).toString("utf8");
};

//-- One mailbox's watch: a connection kept open between ticks (logged in again when it drops or the password changes)
export class EmailMailbox implements ChannelAdapter<EmailMailboxState> {
    readonly provider = "email";
    private client?: MailClient;
    private login?: string;

    constructor(private readonly deps: ChannelDeps & { connect: MailConnect }) {}

    private now() {
        return (this.deps.now ?? Date.now)();
    }

    private async open(account: ChatAccount) {
        if (!account.domain) throw new Error(`${account.user}: no IMAP host`);
        const { host, port } = imapServer(account.domain);
        const login = JSON.stringify([host, port, account.user, account.token]);
        if (this.client?.usable && this.login === login) return this.client;
        await this.close();
        const client = this.deps.connect({ host, port, user: account.user, pass: account.token });
        await client.connect();
        this.client = client;
        this.login = login;
        return client;
    }

    async close() {
        const client = this.client;
        this.client = undefined;
        if (!client) return;
        try {
            if (client.usable) await client.logout();
            else client.close();
        } catch {
            client.close();
        }
    }

    async poll(accounts: ChatAccount[], state: EmailMailboxState, deliver: Deliver) {
        //-- one mailbox per group: the newest registration of it reads it
        const account = accounts[accounts.length - 1];
        if (!account) return;
        let client: MailClient;
        try {
            client = await this.open(account);
        } catch (error) {
            await this.close();
            throw error;
        }
        try {
            const status = await client.status(FOLDER, { uidNext: true, uidValidity: true });
            const validity = status && status.uidValidity !== undefined ? String(status.uidValidity) : "";
            //-- a mailbox first seen (or renumbered) is read from now on: what is already in it isn't news
            if (state.uid === undefined || state.validity !== validity) {
                state.uid = Math.max(0, ((status && status.uidNext) || 1) - 1);
                state.validity = validity;
                this.deps.log(`email ${this.deps.name}: watching ${account.user}'s ${FOLDER} from UID ${state.uid + 1}`);
                return;
            }
            const lock = await client.getMailboxLock(FOLDER);
            try {
                const messages = (await client.fetchAll(`${state.uid + 1}:*`, { uid: true, envelope: true, bodyStructure: true, internalDate: true, headers: HEADERS }, { uid: true }))
                    //-- "n:*" also answers the last message when none is newer
                    .filter((message) => message.uid > (state.uid || 0))
                    .sort((a, b) => a.uid - b.uid)
                    .slice(0, NEW_PER_TICK);
                for (const message of messages) {
                    const item = await this.item(client, account, message, validity);
                    if (item) deliver(account, item);
                    state.uid = message.uid;
                }
            } finally {
                lock.release();
            }
        } catch (error) {
            await this.close();
            throw error;
        }
    }

    private async item(client: MailClient, account: ChatAccount, message: FetchMessageObject, validity: string): Promise<ChatItem | undefined> {
        const envelope = message.envelope || {};
        const me = account.user.toLowerCase();
        const from = addressOf(envelope.from?.[0]);
        const headers = parseHeaders(message.headers);
        if (!from || from === me || isMachineMail(headers, from)) return undefined;
        if (![...(envelope.to || []), ...(envelope.cc || [])].some((entry) => addressOf(entry) === me)) return undefined;
        const { body, files } = partsOf(message.bodyStructure);
        let text = "";
        if (body) {
            try {
                const download = await client.download(String(message.uid), body.part, { uid: true, maxBytes: PART_MAX });
                if (download.content) text = await readAll(download.content);
            } catch (error) {
                this.deps.log(`email ${this.deps.name}: mail ${message.uid}'s text not read (${(error as Error).message})`);
            }
            if (body.html) text = htmlToText(text);
        }
        const date = envelope.date ? new Date(envelope.date).getTime() : NaN;
        const internal = message.internalDate ? new Date(message.internalDate).getTime() : NaN;
        return {
            id: `email:${account.connector}:${me}:${validity}:${message.uid}`,
            provider: "email",
            connector: account.connector,
            at: Number.isFinite(date) ? date : Number.isFinite(internal) ? internal : this.now(),
            account: me,
            mentions: [],
            text: text.trim().slice(0, BODY_MAX),
            ...(files.length && { files }),
            place: {
                uid: String(message.uid),
                folder: FOLDER,
                messageId: envelope.messageId || "",
                inReplyTo: envelope.inReplyTo || headers["in-reply-to"] || "",
                references: headers.references || "",
                subject: envelope.subject || "",
                from,
                to: (envelope.to || []).map(addressOf).filter(Boolean).join(","),
                cc: (envelope.cc || []).map(addressOf).filter(Boolean).join(","),
            },
        };
    }
}

export const emailChannel = (connect: MailConnect = imapConnect): Channel<EmailMailboxState> => ({
    fresh: () => ({}),
    open: (deps) => new EmailMailbox({ ...deps, connect }),
    //-- a watch per mailbox: each is its own login
    group: (account) => account.user.toLowerCase(),
    domain: (value) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i.test(value),
});
