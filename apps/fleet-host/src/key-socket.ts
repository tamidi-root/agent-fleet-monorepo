import { createPrivateKey, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import http from "node:http";
import path from "node:path";

import { type EnvelopeData, type EnvelopeRecipient, openBytes, sealBytes } from "common/envelope-core";
import { agentKeyClaim, verifyAgentKeyEndorsement } from "common/key-ids";

import type { AgentKeyStore, LocalAgentKey, TenantKeyPin } from "./agent-keys.js";
import type { ChatStore } from "./chat/store.js";
import type { Logger } from "./log.js";

//-- The agent's key socket (design/agent-runtime-plan.md §2): the runtime in the agent's container asks fleet-host to
//-- open and seal envelopes and for its platform session; the agent's private keys never leave fleet-host. Writers and
//-- recipients are trusted only when the pinned company key vouches for them (itself, or its endorsement of an agent
//-- key), so neither the platform nor a compromised runtime can add a reader or fake a writer.

//-- another agent's key, as listed by the platform, with the company key's endorsement
export interface PeerKey {
    agentId: string;
    computerId: string;
    keyId: string;
    encryptionPublicKey: string;
    signingPublicKey: string;
    endorsement?: string;
}

export interface KeySocketDeps {
    agentId: string;
    computerId: string;
    tenantKey: TenantKeyPin;
    store: AgentKeyStore;
    session: () => Promise<{ token: string; expiresAt: number }>;
    //-- the computer's chat store: the agent registers its chat accounts and takes the messages the machine's watch
    //-- found for it (chat/watch.ts)
    chat?: ChatStore;
    log: Logger;
}

const MAX_BODY = 32 * 1024 * 1024;
type WebKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const raw = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));

const importAgent = async (local: LocalAgentKey) => {
    const der = (pem: string) => new Uint8Array(createPrivateKey(pem).export({ type: "pkcs8", format: "der" }));
    return {
        id: local.keyId,
        encryption: {
            publicKey: await crypto.subtle.importKey("raw", raw(local.encryptionPublicKey), { name: "X25519" }, true, []),
            privateKey: await crypto.subtle.importKey("pkcs8", der(local.encryptionPrivateKey), { name: "X25519" }, false, ["deriveBits"]),
        },
        signingKey: await crypto.subtle.importKey("pkcs8", der(local.signingPrivateKey), { name: "Ed25519" }, false, ["sign"]),
    };
};

export class KeySocket {
    private server?: http.Server;
    //-- this instance's own socket file; `socketPath` is a link to the newest instance's (see start)
    private ownFile?: string;

    constructor(
        readonly socketPath: string,
        private readonly deps: KeySocketDeps,
    ) {}

    //-- peers the pinned company key endorsed (the key id recomputed from the public halves)
    private async trusted(peers: PeerKey[] = []) {
        const out: PeerKey[] = [];
        for (const peer of peers) {
            const claim = await agentKeyClaim(this.deps.tenantKey.fingerprint, peer);
            if (claim.keyId === peer.keyId && peer.endorsement && (await verifyAgentKeyEndorsement(this.deps.tenantKey.signingPublicKey, claim, peer.endorsement))) out.push(peer);
        }
        return out;
    }

    private async local() {
        const local = this.deps.store.read(this.deps.agentId);
        if (!local?.endorsed) throw new Error("This agent's key isn't confirmed yet");
        return importAgent(local);
    }

    private async open(body: { envelope: EnvelopeData; context: string; writers?: PeerKey[] }) {
        const me = await this.local();
        const verifiers = new Map<string, WebKey>([[this.deps.tenantKey.fingerprint, await crypto.subtle.importKey("raw", raw(this.deps.tenantKey.signingPublicKey), { name: "Ed25519" }, true, ["verify"])]]);
        for (const peer of await this.trusted(body.writers)) {
            verifiers.set(peer.keyId, await crypto.subtle.importKey("raw", raw(peer.signingPublicKey), { name: "Ed25519" }, true, ["verify"]));
        }
        const local = this.deps.store.read(this.deps.agentId);
        if (local) verifiers.set(local.keyId, await crypto.subtle.importKey("raw", raw(local.signingPublicKey), { name: "Ed25519" }, true, ["verify"]));
        const plain = await openBytes(body.envelope, { context: body.context, reader: { id: me.id, keyPair: me.encryption }, verify: (id) => verifiers.get(id) });
        return { plaintext: b64(plain) };
    }

    //-- always for the company key and the agent itself, plus the endorsed peers named
    private async seal(body: { plaintext: string; context: string; recipients?: PeerKey[] }) {
        const me = await this.local();
        const recipients: EnvelopeRecipient[] = [
            { id: this.deps.tenantKey.fingerprint, publicKey: await crypto.subtle.importKey("raw", raw(this.deps.tenantKey.encryptionPublicKey), { name: "X25519" }, true, []) },
            { id: me.id, publicKey: me.encryption.publicKey },
        ];
        for (const peer of await this.trusted(body.recipients)) {
            if (!recipients.some((recipient) => recipient.id === peer.keyId)) {
                recipients.push({ id: peer.keyId, publicKey: await crypto.subtle.importKey("raw", raw(peer.encryptionPublicKey), { name: "X25519" }, true, []) });
            }
        }
        const envelope = await sealBytes(new Uint8Array(Buffer.from(body.plaintext, "base64")), { context: body.context, recipients, writer: { id: me.id, signingKey: me.signingKey } });
        return { envelope };
    }

    private async route(method: string, url: string, body: unknown) {
        if (method === "GET" && url === "/session") return await this.deps.session();
        if (method === "GET" && url === "/whoami") {
            const local = this.deps.store.read(this.deps.agentId);
            return { agentId: this.deps.agentId, computerId: this.deps.computerId, keyId: local?.keyId, endorsed: !!local?.endorsed, tenantKey: this.deps.tenantKey };
        }
        if (method === "POST" && url === "/open") return await this.open(body as Parameters<KeySocket["open"]>[0]);
        if (method === "POST" && url === "/seal") return await this.seal(body as Parameters<KeySocket["seal"]>[0]);
        const chat = this.deps.chat;
        if (chat && url.startsWith("/chat/")) {
            const id = (body as { id?: unknown } | undefined)?.id;
            if (method === "POST" && url === "/chat/accounts") {
                chat.register(this.deps.agentId, (body as { accounts?: unknown } | undefined)?.accounts);
                return { ok: true };
            }
            if (method === "GET" && url === "/chat/messages") return { items: chat.items(this.deps.agentId).map(({ tries: _, ...item }) => item) };
            if (typeof id !== "string") throw new Error("Which message?");
            if (method === "POST" && url === "/chat/done") {
                chat.done(this.deps.agentId, id);
                return { ok: true };
            }
            if (method === "POST" && url === "/chat/failed") return { tries: chat.failed(this.deps.agentId, id) };
        }
        return undefined;
    }

    //-- Each instance listens on a file of its own and points `socketPath` at it with a relative link, swapped
    //-- atomically. A server closing unlinks the file it listened on, so a restart that overlaps the old process's exit
    //-- would otherwise lose the new socket.
    async start() {
        mkdirSync(path.dirname(this.socketPath), { recursive: true, mode: 0o755 });
        const own = path.join(path.dirname(this.socketPath), `keys-${randomBytes(6).toString("hex")}.sock`);
        this.ownFile = own;
        this.server = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            req.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size <= MAX_BODY) chunks.push(chunk);
            });
            req.on("end", async () => {
                const send = (status: number, value: unknown) => {
                    res.writeHead(status, { "content-type": "application/json" });
                    res.end(JSON.stringify(value));
                };
                try {
                    if (size > MAX_BODY) return send(413, { error: "Too large" });
                    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
                    const result = await this.route(req.method || "GET", (req.url || "/").split("?")[0], body);
                    if (result === undefined) return send(404, { error: "Not found" });
                    send(200, result);
                } catch (error) {
                    this.deps.log.warn(`key socket: ${(error as Error).message}`);
                    send(400, { error: (error as Error).message });
                }
            });
        });
        await new Promise<void>((resolve, reject) => {
            this.server!.once("error", reject);
            this.server!.listen(own, () => resolve());
        });
        //-- only the agent's runtime connects: the container's root (this host user, or mapped to it under rootless Docker).
        //-- What the model runs in the container is another user (the runtime image's `agent`) and is refused.
        chmodSync(own, 0o600);
        const link = `${this.socketPath}.${randomBytes(4).toString("hex")}`;
        symlinkSync(path.basename(own), link);
        renameSync(link, this.socketPath);
    }

    async stop() {
        await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
        //-- the link only if it is still this instance's (a newer one may have taken it over)
        const target = (() => {
            try {
                return readlinkSync(this.socketPath);
            } catch {
                return undefined;
            }
        })();
        if (this.ownFile && target === path.basename(this.ownFile)) rmSync(this.socketPath, { force: true });
        if (this.ownFile) rmSync(this.ownFile, { force: true });
    }
}
