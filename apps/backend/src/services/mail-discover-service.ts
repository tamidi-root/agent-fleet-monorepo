import { promises as dns } from "node:dns";
import { isIP } from "node:net";

import { Register } from "@clairejs/core";

import {
    MAIL_PROVIDERS,
    MailGuessSource,
    type MailDiscoverResponse,
    MailSecurity,
    mailDomainOf,
    mailProviderOfHost,
} from "common";

import { Errors } from "../utils/errors";

//-- the whole lookup gives up after this; each step after its share of it
const TOTAL_MS = 5_000;
const STEP_MS = 2_500;
//-- an autoconfig file is a few KB
const MAX_XML = 64 * 1024;

//-- what the lookup reaches out to; replaced in tests
export interface MailLookups {
    fetchText(url: string, timeoutMs: number): Promise<string | undefined>;
    resolveSrv(name: string): Promise<{ name: string; port: number; priority: number }[]>;
    resolveMx(domain: string): Promise<{ exchange: string; priority: number }[]>;
}

type Guess = Omit<MailDiscoverResponse, "domain">;

//-- an address a request must not reach: this machine, the private network, link-local (cloud metadata)
const isPrivate = (address: string) => {
    if (isIP(address) === 6) {
        const lower = address.toLowerCase();
        if (lower.startsWith("::ffff:")) return isPrivate(lower.slice(7));
        return lower === "::1" || lower === "::" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
    }
    const [a, b] = address.split(".").map(Number);
    return (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127) ||
        a >= 224
    );
};

const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T | undefined> =>
    Promise.race([
        work.catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms)),
    ]);

export const realLookups: MailLookups = {
    async fetchText(url, timeoutMs) {
        const host = new URL(url).hostname;
        //-- a domain typed in the console must not make the platform reach its own network
        const addresses = await withTimeout(dns.lookup(host, { all: true }), timeoutMs);
        if (!addresses?.length || addresses.some((item) => isPrivate(item.address))) return undefined;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, {
                redirect: "error",
                signal: controller.signal,
                headers: { accept: "application/xml, text/xml" },
            });
            if (!response.ok) return undefined;
            const text = await response.text();
            return text.length > MAX_XML ? undefined : text;
        } catch {
            return undefined;
        } finally {
            clearTimeout(timer);
        }
    },
    resolveSrv: (name) => dns.resolveSrv(name),
    resolveMx: (domain) => dns.resolveMx(domain),
};

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

//-- the IMAP server in a Thunderbird autoconfig file (clientConfig v1.1): its first incomingServer of type imap
export const imapOfAutoconfig = (xml: string, domain: string): Guess | undefined => {
    const block = /<incomingServer\s+type=["']imap["']\s*>([\s\S]*?)<\/incomingServer>/i.exec(xml)?.[1];
    if (!block) return undefined;
    const tag = (name: string) => new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`, "i").exec(block)?.[1] || "";
    const host = tag("hostname")
        .replace(/%EMAILDOMAIN%/gi, domain)
        .toLowerCase();
    const port = Number(tag("port"));
    const socket = tag("socketType").toUpperCase();
    const security = socket === "SSL" ? MailSecurity.TLS : socket === "STARTTLS" ? MailSecurity.STARTTLS : undefined;
    if (!HOST.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !security) return undefined;
    return { host, port, security, source: MailGuessSource.AUTOCONFIG };
};

const withProvider = (guess: Guess): Guess => {
    const provider = guess.provider || mailProviderOfHost(guess.host);
    return provider ? { ...guess, provider } : guess;
};

//-- The IMAP server for a mail domain (docs/agent-mail-plan.md §2), to prefill the console's settings: nothing is kept,
//-- and the domain is never refused (nothing found is a guess the tenant owner corrects).
@Register()
export class MailDiscoverService {
    lookups: MailLookups = realLookups;

    async discover(value: string): Promise<MailDiscoverResponse> {
        const domain = mailDomainOf(value);
        if (!domain) throw Errors.BAD_USER_INPUT("That isn't a mail domain");
        const found = await withTimeout(this.find(domain), TOTAL_MS);
        return {
            domain,
            ...withProvider(
                found || {
                    host: `imap.${domain}`,
                    port: 993,
                    security: MailSecurity.TLS,
                    source: MailGuessSource.GUESS,
                },
            ),
        };
    }

    private async find(domain: string): Promise<Guess | undefined> {
        //-- a well-known provider's own domain: no lookup needed
        const known = MAIL_PROVIDERS.find((item) => item.domains.includes(domain));
        if (known)
            return {
                host: known.host,
                port: 993,
                security: MailSecurity.TLS,
                source: MailGuessSource.AUTOCONFIG,
                provider: known.provider,
            };
        for (const url of [
            `https://autoconfig.thunderbird.net/v1.1/${domain}`,
            `https://autoconfig.${domain}/mail/config-v1.1.xml`,
        ]) {
            const xml = await this.lookups.fetchText(url, STEP_MS);
            const guess = xml ? imapOfAutoconfig(xml, domain) : undefined;
            if (guess) return guess;
        }
        for (const [name, security] of [
            [`_imaps._tcp.${domain}`, MailSecurity.TLS],
            [`_imap._tcp.${domain}`, MailSecurity.STARTTLS],
        ] as const) {
            const records = (await withTimeout(this.lookups.resolveSrv(name), STEP_MS)) || [];
            //-- "." means the service is not offered (RFC 6186)
            const best = records
                .filter((record) => record.name && record.name !== "." && record.port > 0)
                .sort((left, right) => left.priority - right.priority)[0];
            const host = best?.name.toLowerCase().replace(/\.$/, "");
            if (best && host && HOST.test(host))
                return { host, port: best.port, security, source: MailGuessSource.SRV };
        }
        const exchanges = ((await withTimeout(this.lookups.resolveMx(domain), STEP_MS)) || []).sort(
            (left, right) => left.priority - right.priority,
        );
        for (const exchange of exchanges) {
            const provider = mailProviderOfHost(exchange.exchange);
            const entry = MAIL_PROVIDERS.find((item) => item.provider === provider);
            if (entry)
                return {
                    host: entry.host,
                    port: 993,
                    security: MailSecurity.TLS,
                    source: MailGuessSource.MX,
                    provider: entry.provider,
                };
        }
        return undefined;
    }
}
