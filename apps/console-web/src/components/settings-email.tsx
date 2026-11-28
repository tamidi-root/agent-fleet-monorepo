import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";

import type { SettingsEmail } from "common";

export function EmailSection({ email }: { email: SettingsEmail }) {
    const navigator = useNavigator();

    return (
        <section className="panel" aria-labelledby="em-h">
            <div className="ph">
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <h2 id="em-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="settings.email.title" /></h2>
                    <p className="help"><Tlt id="settings.email.help" data={{ domain: email.domain }} /></p>
                </div>
                <span className={`b ${email.mxOk ? "okb" : "off"}`}><span className="d" /><Tlt id={email.mxOk ? "settings.email.mxOk" : "settings.email.mxMissing"} /></span>
            </div>
            {!email.mailboxes.length ? (
                <p className="meta" style={{ margin: 0 }}><Tlt id="settings.email.empty" data={{ domain: email.domain }} /></p>
            ) : (
                <>
                    <div style={{ overflowX: "auto" }}>
                        <table style={{ minWidth: 640 }}>
                            <thead>
                                <tr>
                                    <th scope="col"><Tlt id="settings.email.address" /></th>
                                    <th scope="col"><Tlt id="settings.email.agent" /></th>
                                    <th scope="col"><Tlt id="settings.email.role" /></th>
                                    <th scope="col"><Tlt id="settings.email.status" /></th>
                                </tr>
                            </thead>
                            <tbody>
                                {email.mailboxes.map((mailbox) => (
                                    <tr key={mailbox.agentId}>
                                        <td className="mono" style={{ fontSize: 12 }}>{mailbox.email}</td>
                                        <td style={{ fontWeight: 600 }}>
                                            <a
                                                href={`/team/${mailbox.agentId}`}
                                                onClick={(event) => {
                                                    event.preventDefault();
                                                    navigator.navigate(`/team/${mailbox.agentId}`);
                                                }}
                                                style={{ color: "var(--ink)", textDecoration: "none" }}>
                                                {mailbox.name}
                                            </a>
                                        </td>
                                        <td><Tlt id={`settings.role.${mailbox.role}`} /></td>
                                        <td>
                                            <span className={`b ${mailbox.hasPassword ? "okb" : "act"}`}>
                                                <span className="d" />
                                                <Tlt id={mailbox.hasPassword ? "settings.email.connected" : "settings.email.passwordNeeded"} />
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {email.mailboxes.some((mailbox) => !mailbox.hasPassword) && <span className="meta"><Tlt id="settings.email.fix" /></span>}
                </>
            )}
        </section>
    );
}
