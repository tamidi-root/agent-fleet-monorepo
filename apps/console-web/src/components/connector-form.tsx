import { getText, Tlt } from "@clairejs/react";

import { CONNECTOR_ROLES, type CatalogEntry, ConnectorAccess, type ConnectorAccessMap, type checkConnectorDetails, listValues, type Role } from "common";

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

//-- a catalog entry's fields, each with what to put there or, once something wrong is typed, what's wrong
export function ConnectorFields({ entry, fields, checked, onChange }: { entry: CatalogEntry; fields: Record<string, string>; checked: ReturnType<typeof checkConnectorDetails>; onChange: (fields: Record<string, string>) => void }) {
    return entry.fields.map((field) => (
        <div className="f" key={field.key}>
            <label className="lbl" htmlFor={`cn-${field.key}`}><Tlt id={`connectors.field.${field.key}`} />{field.required ? "" : ` ${getText(<Tlt id="connectors.optional" />)}`}</label>
            {field.list ? (
                <TagInput className="fin" id={`cn-${field.key}`} values={listValues(fields[field.key])} onChange={(values) => onChange({ ...fields, [field.key]: values.join(" ") })} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} describedBy={`cn-${field.key}-hint`} />
            ) : field.kind === "text" && field.key === "notes" ? (
                <textarea className="fin" id={`cn-${field.key}`} value={fields[field.key] || ""} onChange={(event) => onChange({ ...fields, [field.key]: event.target.value })} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} aria-describedby={`cn-${field.key}-hint`} style={{ height: 72, padding: "10px 12px" }} />
            ) : (
                <input className="fin" id={`cn-${field.key}`} value={fields[field.key] || ""} onChange={(event) => onChange({ ...fields, [field.key]: event.target.value })} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} aria-describedby={`cn-${field.key}-hint`} autoComplete="off" style={{ fontFamily: '"JetBrains Mono", monospace' }} />
            )}
            {"field" in checked && checked.field === field.key && fields[field.key]?.trim() ? (
                <span className="help" id={`cn-${field.key}-hint`} role="alert" style={{ color: "var(--danger)" }}><Tlt id={`connectors.invalid.${entry.id}.${field.key}`} /></span>
            ) : (
                <span className="help" id={`cn-${field.key}-hint`}><Tlt id={`connectors.hint.${entry.id}.${field.key}`} /></span>
            )}
        </div>
    ));
}

//-- a list field's values, shown as tags
export function Tags({ value }: { value: string }) {
    return (
        <span className="tags-view">
            {listValues(value).map((item) => <span key={item} className="tag">{item}</span>)}
        </span>
    );
}
