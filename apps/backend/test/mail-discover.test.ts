import { beforeEach, describe, expect, it } from "vitest";

import { MailGuessSource, MailProvider, MailSecurity } from "common";

import { baseDomainOf, imapOfAutoconfig, type MailLookups, MailDiscoverService } from "../src/services/mail-discover-service";

const gmail = (host: string) => `<clientConfig version="1.1"><emailProvider id="googlemail.com">
    <incomingServer type="imap"><hostname>${host}</hostname><port>993</port><socketType>SSL</socketType></incomingServer>
  </emailProvider></clientConfig>`;

const AUTOCONFIG = `<?xml version="1.0"?>
<clientConfig version="1.1">
  <emailProvider id="example.com">
    <incomingServer type="pop3"><hostname>pop.example.com</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
    <incomingServer type="imap">
      <hostname>mail.%EMAILDOMAIN%</hostname>
      <port>143</port>
      <socketType>STARTTLS</socketType>
    </incomingServer>
  </emailProvider>
</clientConfig>`;

let fetched: string[];
let lookups: MailLookups;
let service: MailDiscoverService;

beforeEach(() => {
    fetched = [];
    lookups = {
        fetchText: async (url) => {
            fetched.push(url);
            return undefined;
        },
        resolveSrv: async () => [],
        resolveMx: async () => [],
    };
    service = new MailDiscoverService();
    service.lookups = lookups;
});

describe("the IMAP server for a mail domain", () => {
    it("a provider's own domain is looked up too, never kept in the code; an address is cut to its domain", async () => {
        lookups.fetchText = async (url) => {
            fetched.push(url);
            return url === "https://autoconfig.thunderbird.net/v1.1/gmail.com" ? gmail("imap.gmail.com") : undefined;
        };
        expect(await service.discover("Me@Gmail.com")).toEqual({
            domain: "gmail.com",
            host: "imap.gmail.com",
            port: 993,
            security: MailSecurity.TLS,
            source: MailGuessSource.AUTOCONFIG,
            provider: MailProvider.GOOGLE,
        });
        expect(fetched).toContain("https://autoconfig.thunderbird.net/v1.1/gmail.com");
        //-- the provider moving its server: the new one, with no change here
        lookups.fetchText = async (url) => (url.endsWith("/gmail.com") ? gmail("imap2.gmail.com") : undefined);
        expect(await service.discover("gmail.com")).toMatchObject({ host: "imap2.gmail.com" });
    });

    it("reads Mozilla's database, then the domain's own autoconfig", async () => {
        lookups.fetchText = async (url) => {
            fetched.push(url);
            return url.startsWith("https://autoconfig.company.com/") ? AUTOCONFIG : undefined;
        };
        expect(await service.discover("company.com")).toEqual({
            domain: "company.com",
            host: "mail.company.com",
            port: 143,
            security: MailSecurity.STARTTLS,
            source: MailGuessSource.AUTOCONFIG,
        });
        expect(fetched).toEqual([
            "https://autoconfig.thunderbird.net/v1.1/company.com",
            "https://autoconfig.company.com/mail/config-v1.1.xml",
        ]);
    });

    it("then the domain's SRV records, the best first; '.' means not offered", async () => {
        lookups.resolveSrv = async (name) =>
            name === "_imaps._tcp.company.com"
                ? [
                      { name: ".", port: 0, priority: 0 },
                      { name: "imap2.company.com", port: 993, priority: 20 },
                      { name: "imap.company.com.", port: 993, priority: 10 },
                  ]
                : [];
        expect(await service.discover("company.com")).toMatchObject({
            host: "imap.company.com",
            port: 993,
            security: MailSecurity.TLS,
            source: MailGuessSource.SRV,
        });
    });

    it("then its mail servers' domain in Mozilla's database: Google Workspace, Microsoft 365", async () => {
        lookups.fetchText = async (url) => {
            fetched.push(url);
            if (url.endsWith("/v1.1/google.com")) return gmail("imap.gmail.com");
            if (url.endsWith("/v1.1/outlook.com")) return gmail("outlook.office365.com");
            return undefined;
        };
        lookups.resolveMx = async () => [
            { exchange: "aspmx.l.google.com", priority: 1 },
            { exchange: "alt1.aspmx.l.google.com", priority: 5 },
        ];
        expect(await service.discover("company.com")).toMatchObject({
            host: "imap.gmail.com",
            source: MailGuessSource.MX,
            provider: MailProvider.GOOGLE,
        });
        //-- both Google servers share one domain: asked once
        expect(fetched.filter((url) => url.endsWith("/google.com"))).toHaveLength(1);
        lookups.resolveMx = async () => [{ exchange: "company-com.mail.protection.outlook.com", priority: 0 }];
        expect(await service.discover("company.com")).toMatchObject({ host: "outlook.office365.com", provider: MailProvider.MICROSOFT });
    });

    it("nothing found, or a lookup failing: imap.<domain> as a guess, never refused", async () => {
        lookups.resolveMx = async () => {
            throw new Error("ENOTFOUND");
        };
        expect(await service.discover("company.com")).toEqual({
            domain: "company.com",
            host: "imap.company.com",
            port: 993,
            security: MailSecurity.TLS,
            source: MailGuessSource.GUESS,
        });
    });

    it("refuses what isn't a domain", async () => {
        await expect(service.discover("not a domain")).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
        await expect(service.discover("localhost")).rejects.toMatchObject({ name: "BAD_USER_INPUT" });
    });
});

describe("a server's base domain", () => {
    it("is its last two labels, three under a short second level", () => {
        expect(baseDomainOf("aspmx.l.google.com.")).toBe("google.com");
        expect(baseDomainOf("mx1.mail.company.co.uk")).toBe("company.co.uk");
        expect(baseDomainOf("localhost")).toBe("");
    });
});

describe("an autoconfig file", () => {
    it("gives its IMAP server only, and nothing it can't read", () => {
        expect(imapOfAutoconfig(AUTOCONFIG, "company.com")).toEqual({
            host: "mail.company.com",
            port: 143,
            security: MailSecurity.STARTTLS,
            source: MailGuessSource.AUTOCONFIG,
        });
        expect(imapOfAutoconfig(AUTOCONFIG.replace("STARTTLS", "plain"), "company.com")).toBeUndefined();
        expect(imapOfAutoconfig("<clientConfig/>", "company.com")).toBeUndefined();
    });
});
