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

//-- the providers the console has a word for, known by their server names (IMAP or MX). Only names: their IMAP servers
//-- are always looked up (GET /mail/discover), never kept here, so a provider moving its server needs no change.
export const MAIL_PROVIDERS: { provider: MailProvider; names: RegExp }[] = [
    { provider: MailProvider.GOOGLE, names: /(^|\.)(google\.com|googlemail\.com|gmail\.com)$/ },
    { provider: MailProvider.MICROSOFT, names: /(^|\.)(outlook\.com|office365\.com|office365\.us)$/ },
    { provider: MailProvider.ZOHO, names: /(^|\.)zoho(mail)?\.(com|eu|in)$/ },
    { provider: MailProvider.YAHOO, names: /(^|\.)(yahoodns\.net|yahoo\.com)$/ },
    { provider: MailProvider.ICLOUD, names: /(^|\.)(icloud\.com|me\.com)$/ },
    { provider: MailProvider.FASTMAIL, names: /(^|\.)(messagingengine\.com|fastmail\.com)$/ },
];

//-- the provider a server name belongs to, if it is one of them
export const mailProviderOfHost = (host: string): MailProvider | undefined => {
    const name = host.trim().toLowerCase().replace(/\.$/, "");
    return MAIL_PROVIDERS.find((item) => item.names.test(name))?.provider;
};
