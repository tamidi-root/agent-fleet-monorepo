import { getText, Tlt } from "@clairejs/react";

import { CONNECTOR_ROLES, type CatalogEntry, ConnectorAccess, type ConnectorAccessMap, type checkConnectorDetails, listValues, MailProvider, MailSecurity, type Role } from "common";

import { Icon, type IconName, Linked } from "ui";
import { TagInput } from "./tag-input";

const ACCESS = [ConnectorAccess.NONE, ConnectorAccess.READ, ConnectorAccess.READ_WRITE];

//-- each access level's icon: none, read only, read and write, git only
const ACCESS_ICON: Record<ConnectorAccess, IconName> = {
    [ConnectorAccess.NONE]: "none",
    [ConnectorAccess.READ]: "read",
    [ConnectorAccess.READ_WRITE]: "edit",
    [ConnectorAccess.GIT]: "git",
};

//-- a role and its access as an icon; the level's name is its tooltip and accessible name
export function AccessBadge({ role, level }: { role: Role; level: ConnectorAccess }) {
    const name = getText(<Tlt id={`connectors.access.${level}`} />);
    return (
        <span className={`access-badge${level === ConnectorAccess.NONE ? " off" : ""}`} title={name}>
            <Tlt id={`team.role.${role}`} />
            <span role="img" aria-label={name} style={{ display: "inline-flex" }}>
                <Icon name={ACCESS_ICON[level]} size={14} />
            </span>
        </span>
    );
}

//-- who may use a connector: each role a row, its access a radio group; git only where the catalog gives it to a role
export function AccessTable({ entry, access, onChange }: { entry: CatalogEntry; access: ConnectorAccessMap; onChange: (access: ConnectorAccessMap) => void }) {
    const git = (role: Role) => entry.access[role] === ConnectorAccess.GIT || access[role] === ConnectorAccess.GIT;
    const columns = CONNECTOR_ROLES.some(git) ? [...ACCESS, ConnectorAccess.GIT] : ACCESS;
    return (
        <table>
            <thead>
                <tr>
                    <th><Tlt id="connectors.add.role" /></th>
                    {columns.map((item) => <th key={item}><Tlt id={`connectors.access.${item}`} /></th>)}
                </tr>
            </thead>
            <tbody>
                {CONNECTOR_ROLES.map((role) => (
                    <tr key={role}>
                        <td><Tlt id={`team.role.${role}`} /></td>
                        {columns.map((item) => (
                            <td key={item}>
                                {(item !== ConnectorAccess.GIT || git(role)) && <input type="radio" name={`cn-access-${role}`} aria-label={`${getText(<Tlt id={`team.role.${role}`} />)}: ${getText(<Tlt id={`connectors.access.${item}`} />)}`} checked={access[role] === item} onChange={() => onChange({ ...access, [role]: item })} />}
                            </td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

//-- a catalog entry's fields, each with what to put there or, once something wrong is typed, what's wrong
export function ConnectorFields({ entry, fields, checked, onChange }: { entry: CatalogEntry; fields: Record<string, string>; checked: ReturnType<typeof checkConnectorDetails>; onChange: (fields: Record<string, string>) => void }) {
    return entry.fields.map((field) => (
            <div className="f" key={field.key}>
                <label className="lbl" htmlFor={`cn-${field.key}`}><Tlt id={`connectors.field.${field.key}`} />{field.required ? "" : ` ${getText(<Tlt id="connectors.optional" />)}`}</label>
                {field.list ? (
                    <TagInput className="fin" id={`cn-${field.key}`} values={listValues(fields[field.key])} onChange={(values) => onChange({ ...fields, [field.key]: values.join(" ") })} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} describedBy={`cn-${field.key}-hint`} />
                ) : (
                    <input className="fin" id={`cn-${field.key}`} type="text" value={fields[field.key] || ""} onChange={(event) => onChange({ ...fields, [field.key]: event.target.value })} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} aria-describedby={`cn-${field.key}-hint`} autoComplete="off" style={{ fontFamily: '"JetBrains Mono", monospace' }} />
                )}
                {"field" in checked && checked.field === field.key && fields[field.key]?.trim() ? (
                    <span className="help" id={`cn-${field.key}-hint`} role="alert" style={{ color: "var(--danger)" }}><Tlt id={`connectors.invalid.${entry.id}.${field.key}`} /></span>
                ) : (
                    <span className="help" id={`cn-${field.key}-hint`}><Tlt id={`connectors.hint.${entry.id}.${field.key}`} /></span>
                )}
            </div>
        ));
}

//-- how many setup steps a connector takes before signing in (connectors.signInSetup.<id>.<n>)
const SETUP_STEPS: Record<string, number> = { github: 3, "azure-devops": 3, "google-chat-read": 2 };

//-- what to set up before signing in, and where to install our app when there is one to install
export function SignInSetup({ entry }: { entry: CatalogEntry }) {
    const steps = SETUP_STEPS[entry.id] || 0;
    if (!steps) return null;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span className="lbl"><Tlt id="connectors.signIn.setupTitle" /></span>
            <ol className="help" style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>
                {Array.from({ length: steps }, (_, index) => <li key={index}><Tlt id={`connectors.signInSetup.${entry.id}.${index + 1}`} /></li>)}
            </ol>
            {entry.signIn?.installUrl && (
                <a className="btn secondary sm" href={entry.signIn.installUrl} target="_blank" rel="noreferrer" style={{ alignSelf: "flex-start" }}>
                    <Tlt id="connectors.signIn.install" />
                </a>
            )}
        </div>
    );
}

//-- a list field's values, shown as tags
export function Tags({ value }: { value: string }) {
    return (
        <span className="tags-view">
            {listValues(value).map((item) => <span key={item} className="tag">{item}</span>)}
        </span>
    );
}

//-- An inbox's IMAP settings (docs/agent-mail-plan.md §2): prefilled from its domain, each one can be changed. Editing,
//-- an empty password keeps the current one.
//-- `addressFixed`: the address typed in the step before, shown read-only above the name (ImapAddress), not here
export function ImapFields({ fields, checked, provider, editing, addressFixed, onChange }: { fields: Record<string, string>; checked: ReturnType<typeof checkConnectorDetails>; provider?: MailProvider; editing?: boolean; addressFixed?: boolean; onChange: (fields: Record<string, string>) => void }) {
    const wrong = "field" in checked ? checked.field : undefined;
    const input = (key: string, type: "text" | "password" | "email" = "text") => (
        <div className="f" key={key}>
            <label className="lbl" htmlFor={`cn-${key}`}><Tlt id={`connectors.field.${key}`} /></label>
            <input className="fin" id={`cn-${key}`} type={type} value={fields[key] || ""} onChange={(event) => onChange({ ...fields, [key]: event.target.value })} placeholder={type === "password" ? undefined : getText(<Tlt id={`connectors.placeholder.imap.${key}`} />)} aria-describedby={`cn-${key}-hint`} autoComplete={type === "password" ? "new-password" : "off"} style={{ fontFamily: '"JetBrains Mono", monospace' }} />
            {wrong === key && fields[key]?.trim() ? (
                <span className="help" id={`cn-${key}-hint`} role="alert" style={{ color: "var(--danger)" }}><Tlt id={`connectors.invalid.imap.${key}`} /></span>
            ) : key === "password" ? (
                <span className="help" id={`cn-${key}-hint`}>
                    {editing ? (
                        <Tlt id="connectors.hint.imap.passwordKeep" />
                    ) : (
                        <>
                            {provider === MailProvider.GOOGLE && (
                                <>
                                    <Linked text={getText(<Tlt id="connectors.hint.imap.passwordGoogle" />)} />
                                    <br />
                                </>
                            )}
                            <Tlt id="connectors.hint.imap.password" />
                        </>
                    )}
                </span>
            ) : null}
        </div>
    );
    return (
        <>
            {provider === MailProvider.MICROSOFT && <span className="help" role="alert" style={{ color: "var(--danger)" }}><Tlt id="connectors.imap.microsoft" /></span>}
            {!addressFixed && input("user", "email")}
            {input("password", "password")}
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 96px 140px", gap: 12 }}>
                {input("host")}
                {input("port")}
                <div className="f">
                    <label className="lbl" htmlFor="cn-security"><Tlt id="connectors.field.security" /></label>
                    <select className="fin" id="cn-security" value={fields.security || MailSecurity.TLS} onChange={(event) => onChange({ ...fields, security: event.target.value })}>
                        <option value={MailSecurity.TLS}>{getText(<Tlt id="connectors.imap.security.tls" />)}</option>
                        <option value={MailSecurity.STARTTLS}>{getText(<Tlt id="connectors.imap.security.starttls" />)}</option>
                    </select>
                </div>
            </div>
        </>
    );
}

//-- the inbox's address, as typed in the step before: shown, not edited (Back changes it)
export function ImapAddress({ address }: { address: string }) {
    return (
        <div className="f">
            <span className="lbl"><Tlt id="connectors.field.user" /></span>
            <span className="mono" style={{ fontSize: 15 }}>{address}</span>
        </div>
    );
}
