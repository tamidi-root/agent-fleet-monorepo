import { beforeEach, describe, expect, it } from "vitest";

import { MailGuessSource, MailProvider, MailSecurity } from "common";

import { imapOfAutoconfig, type MailLookups, MailDiscoverService } from "../src/services/mail-discover-service";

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
    it("a provider's own domain needs no lookup; an address is cut to its domain", async () => {
        expect(await service.discover("Me@Gmail.com")).toEqual({
            domain: "gmail.com",
            host: "imap.gmail.com",
            port: 993,
            security: MailSecurity.TLS,
            source: MailGuessSource.AUTOCONFIG,
            provider: MailProvider.GOOGLE,
        });
        expect(fetched).toEqual([]);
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

    it("then its mail servers: Google Workspace and Microsoft 365 are known", async () => {
        lookups.resolveMx = async () => [
            { exchange: "aspmx.l.google.com", priority: 1 },
            { exchange: "alt1.aspmx.l.google.com", priority: 5 },
        ];
        expect(await service.discover("company.com")).toMatchObject({
            host: "imap.gmail.com",
            source: MailGuessSource.MX,
            provider: MailProvider.GOOGLE,
        });
        lookups.resolveMx = async () => [{ exchange: "company-com.mail.protection.outlook.com", priority: 0 }];
        expect(await service.discover("company.com")).toMatchObject({ provider: MailProvider.MICROSOFT });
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
