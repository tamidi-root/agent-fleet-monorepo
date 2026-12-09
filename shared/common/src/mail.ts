//-- Inboxes agents read (docs/agent-mail-plan.md): the IMAP connector's server settings, as guessed from a mail domain.

export enum MailSecurity {
    TLS = "tls",
    STARTTLS = "starttls",
}

//-- where a guess came from: the provider's published settings, the domain's DNS, its mail servers, or nothing found
export enum MailGuessSource {
    AUTOCONFIG = "autoconfig",
    SRV = "srv",
    MX = "mx",
    GUESS = "guess",
}

//-- the providers the console has a word for (an app password for Google; Microsoft refuses passwords for IMAP)
export enum MailProvider {
    GOOGLE = "google",
    MICROSOFT = "microsoft",
    ZOHO = "zoho",
    YAHOO = "yahoo",
    ICLOUD = "icloud",
    FASTMAIL = "fastmail",
}

export const MAX_AGENT_MAILBOXES = 5;

const DOMAIN = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

//-- the mail domain of what was typed (a domain, or a whole address), or "" when it isn't one
export const mailDomainOf = (value: string): string => {
    const domain = value.trim().toLowerCase().replace(/^.*@/, "").replace(/\.$/, "");
    return DOMAIN.test(domain) ? domain : "";
};

//-- the providers' IMAP servers, by the domains people's addresses are on and by their mail servers (MX)
export const MAIL_PROVIDERS: { provider: MailProvider; host: string; domains: string[]; mx: RegExp }[] = [
    {
        provider: MailProvider.GOOGLE,
        host: "imap.gmail.com",
        domains: ["gmail.com", "googlemail.com"],
        mx: /(^|\.)(google\.com|googlemail\.com)$/,
    },
    {
        provider: MailProvider.MICROSOFT,
        host: "outlook.office365.com",
        domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
        mx: /(^|\.)(outlook\.com|office365\.us)$/,
    },
    {
        provider: MailProvider.ZOHO,
        host: "imap.zoho.com",
        domains: ["zoho.com", "zohomail.com"],
        mx: /(^|\.)zoho(mail)?\.(com|eu|in)$/,
    },
    {
        provider: MailProvider.YAHOO,
        host: "imap.mail.yahoo.com",
        domains: ["yahoo.com", "ymail.com"],
        mx: /(^|\.)yahoodns\.net$/,
    },
    {
        provider: MailProvider.ICLOUD,
        host: "imap.mail.me.com",
        domains: ["icloud.com", "me.com", "mac.com"],
        mx: /(^|\.)icloud\.com$/,
    },
    {
        provider: MailProvider.FASTMAIL,
        host: "imap.fastmail.com",
        domains: ["fastmail.com", "fastmail.fm"],
        mx: /(^|\.)messagingengine\.com$/,
    },
];

//-- the provider a server name belongs to, if it is one of them
export const mailProviderOfHost = (host: string): MailProvider | undefined => {
    const name = host.trim().toLowerCase().replace(/\.$/, "");
    return MAIL_PROVIDERS.find((item) => item.host === name || item.mx.test(name))?.provider;
};

//-- the IMAP server of a well-known provider's own domain (gmail.com, outlook.com…): known without any lookup, so the
//-- console fills it in at once and asks the platform only about other domains
export const knownMailServer = (domain: string): { host: string; port: number; security: MailSecurity; source: MailGuessSource; provider: MailProvider } | undefined => {
    const known = MAIL_PROVIDERS.find((item) => item.domains.includes(domain.trim().toLowerCase()));
    return known && { host: known.host, port: 993, security: MailSecurity.TLS, source: MailGuessSource.AUTOCONFIG, provider: known.provider };
};
