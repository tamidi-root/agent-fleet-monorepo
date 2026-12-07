import { getText, Tlt } from "@clairejs/react";

import { CONNECTOR_ROLES, type CatalogEntry, ConnectorAccess, type ConnectorAccessMap, type checkConnectorDetails, listValues, type Role } from "common";

import { redirectUri } from "../helpers/connector-sign-in";
import { notify } from "../helpers/notify";
import { TagInput } from "./tag-input";

const ACCESS = [ConnectorAccess.NONE, ConnectorAccess.READ, ConnectorAccess.READ_WRITE];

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

//-- a catalog entry's fields of one part, each with what to put there or, once something wrong is typed, what's wrong.
//-- `keep`: secret fields left empty keep what is there
export function ConnectorFields({ entry, part = "details", fields, checked, keep, onChange }: { entry: CatalogEntry; part?: "details" | "client"; fields: Record<string, string>; checked: ReturnType<typeof checkConnectorDetails>; keep?: boolean; onChange: (fields: Record<string, string>) => void }) {
    return entry.fields
        .filter((field) => (field.part || "details") === part)
        .map((field) => (
            <div className="f" key={field.key}>
                <label className="lbl" htmlFor={`cn-${field.key}`}><Tlt id={`connectors.field.${field.key}`} />{field.required && !(keep && field.kind === "secret") ? "" : ` ${getText(<Tlt id="connectors.optional" />)}`}</label>
                {field.list ? (
                    <TagInput className="fin" id={`cn-${field.key}`} values={listValues(fields[field.key])} onChange={(values) => onChange({ ...fields, [field.key]: values.join(" ") })} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} describedBy={`cn-${field.key}-hint`} />
                ) : (
                    <input className="fin" id={`cn-${field.key}`} type={field.kind === "secret" ? "password" : "text"} value={fields[field.key] || ""} onChange={(event) => onChange({ ...fields, [field.key]: event.target.value })} placeholder={field.kind === "secret" ? undefined : getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} aria-describedby={`cn-${field.key}-hint`} autoComplete="off" style={{ fontFamily: '"JetBrains Mono", monospace' }} />
                )}
                {"field" in checked && checked.field === field.key && fields[field.key]?.trim() ? (
                    <span className="help" id={`cn-${field.key}-hint`} role="alert" style={{ color: "var(--danger)" }}><Tlt id={`connectors.invalid.${entry.id}.${field.key}`} /></span>
                ) : (
                    <span className="help" id={`cn-${field.key}-hint`}><Tlt id={keep && field.kind === "secret" ? "connectors.edit.keepSecret" : `connectors.hint.${entry.id}.${field.key}`} /></span>
                )}
            </div>
        ));
}

//-- how many setup steps a connector takes before signing in (connectors.signInSetup.<id>.<n>)
const SETUP_STEPS: Record<string, number> = { github: 5, "azure-devops": 3 };

//-- what to set up before signing in; with the tenant owner's own app, the redirect URL to register too
export function SignInSetup({ entry }: { entry: CatalogEntry }) {
    const steps = SETUP_STEPS[entry.id] || 0;
    const ownApp = entry.signIn?.client === "owner";
    if (!steps && !ownApp) return null;
    const url = redirectUri();
    const copy = async () => {
        await navigator.clipboard.writeText(url);
        notify({ message: getText(<Tlt id="connectors.signIn.copied" />), kind: "ok" });
    };
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span className="lbl"><Tlt id="connectors.signIn.setupTitle" /></span>
            <ol className="help" style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>
                {Array.from({ length: steps }, (_, index) => <li key={index}><Tlt id={`connectors.signInSetup.${entry.id}.${index + 1}`} /></li>)}
            </ol>
            {ownApp && (
                <div className="f">
                    <span className="lbl"><Tlt id="connectors.signIn.callback" /></span>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <code className="fin" style={{ flex: 1, display: "flex", alignItems: "center", fontFamily: '"JetBrains Mono", monospace', fontSize: 13, overflowWrap: "anywhere" }}>{url}</code>
                        <button className="btn ghost sm" type="button" onClick={copy}><Tlt id="connectors.signIn.copy" /></button>
                    </div>
                </div>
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
