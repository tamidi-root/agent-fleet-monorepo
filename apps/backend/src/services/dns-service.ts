import { Register } from "@clairejs/core";
import { promises as dns } from "dns";

import { DOMAIN_PATTERN, normalizeDomain } from "common";

export interface DomainDnsInfo {
    domain: string;
    valid: boolean;
    mx: string[];
    mxPriority?: number;
    imap?: string;
    spf: boolean;
}

//-- Checks the mail domain the agents' mailboxes live on: MX, IMAP autodiscovery (SRV _imaps._tcp,
//-- else the first MX host on 993) and SPF.
@Register()
export class DnsService {
    async check(input: string): Promise<DomainDnsInfo> {
        const domain = normalizeDomain(input);

        if (!DOMAIN_PATTERN.test(domain)) {
            return { domain, valid: false, mx: [], spf: false };
        }

        const [mxRecords, srvRecords, txtRecords] = await Promise.all([
            dns.resolveMx(domain).catch(() => []),
            dns.resolveSrv(`_imaps._tcp.${domain}`).catch(() => []),
            dns.resolveTxt(domain).catch(() => [] as string[][]),
        ]);

        const mx = [...mxRecords].sort((a, b) => a.priority - b.priority);
        const srv = srvRecords.find((record) => record.name && record.name !== ".");
        const imap = srv ? `${srv.name}:${srv.port}` : mx[0] ? `${mx[0].exchange}:993` : undefined;

        return {
            domain,
            valid: true,
            mx: mx.map((record) => record.exchange),
            mxPriority: mx[0]?.priority,
            imap,
            spf: txtRecords.some((chunks) => chunks.join("").toLowerCase().startsWith("v=spf1")),
        };
    }
}
