import { promises as dns } from "node:dns";
import { isIP } from "node:net";

import { Register } from "@clairejs/core";

import {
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

//-- the domain a server name is registered under: its last two labels, three under a short second level (co.uk, com.vn)
export const baseDomainOf = (host: string): string => {
    const labels = host.toLowerCase().replace(/\.$/, "").split(".");
    if (labels.length < 2) return "";
    const short = labels.length > 2 && labels[labels.length - 1].length === 2 && labels[labels.length - 2].length <= 3;
    return labels.slice(short ? -3 : -2).join(".");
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

    //-- the IMAP server Mozilla's ISP database lists for a domain; %EMAILDOMAIN% stands for the domain asked about
    private async ispdb(listed: string, domain: string): Promise<Guess | undefined> {
        const xml = await this.lookups.fetchText(`https://autoconfig.thunderbird.net/v1.1/${listed}`, STEP_MS);
        return xml ? imapOfAutoconfig(xml, domain) : undefined;
    }

    //-- the SRV record of one IMAP service, the best first; "." means the service is not offered (RFC 6186)
    private async srv(name: string, security: MailSecurity): Promise<Guess | undefined> {
        const records = (await withTimeout(this.lookups.resolveSrv(name), STEP_MS)) || [];
        const best = records
            .filter((record) => record.name && record.name !== "." && record.port > 0)
            .sort((left, right) => left.priority - right.priority)[0];
        const host = best?.name.toLowerCase().replace(/\.$/, "");
        return best && host && HOST.test(host) ? { host, port: best.port, security, source: MailGuessSource.SRV } : undefined;
    }

    //-- a domain hosted by a provider (Google Workspace, Microsoft 365…): Mozilla's database by its mail servers' domain,
    //-- as Thunderbird does (aspmx.l.google.com → google.com → the provider's server)
    private async mx(domain: string): Promise<Guess | undefined> {
        const exchanges = ((await withTimeout(this.lookups.resolveMx(domain), STEP_MS)) || []).sort(
            (left, right) => left.priority - right.priority,
        );
        const bases = [...new Set(exchanges.map((exchange) => baseDomainOf(exchange.exchange)))].filter(
            (base) => base && base !== domain,
        );
        for (const base of bases) {
            const guess = await this.ispdb(base, domain);
            if (guess) return { ...guess, source: MailGuessSource.MX };
        }
        return undefined;
    }

    private async ownAutoconfig(domain: string): Promise<Guess | undefined> {
        const xml = await this.lookups.fetchText(`https://autoconfig.${domain}/mail/config-v1.1.xml`, STEP_MS);
        return xml ? imapOfAutoconfig(xml, domain) : undefined;
    }

    //-- every provider is looked up, gmail.com included: no server is kept in the code. The lookups run at once (one slow
    //-- DNS answer must not use up the time of the others); the first answer in this order wins.
    private async find(domain: string): Promise<Guess | undefined> {
        const tries = [
            () => this.ispdb(domain, domain),
            () => this.ownAutoconfig(domain),
            () => this.srv(`_imaps._tcp.${domain}`, MailSecurity.TLS),
            () => this.srv(`_imap._tcp.${domain}`, MailSecurity.STARTTLS),
            () => this.mx(domain),
        ].map((run) => run().catch(() => undefined));
        for (const attempt of tries) {
            const guess = await attempt;
            if (guess) return guess;
        }
        return undefined;
    }
}
