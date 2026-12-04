import { getText, Tlt } from "@clairejs/react";
import { useState } from "react";

import { CONNECTOR_ROLES, type CatalogEntry, ConnectorAccess, type ConnectorAccessMap, type checkConnectorDetails, listValues } from "common";

const ACCESS = [ConnectorAccess.NONE, ConnectorAccess.READ, ConnectorAccess.READ_WRITE];

//-- who may use a connector: each role a row, its access a radio group
export function AccessTable({ access, onChange }: { access: ConnectorAccessMap; onChange: (access: ConnectorAccessMap) => void }) {
    return (
        <table>
            <thead>
                <tr>
                    <th><Tlt id="connectors.add.role" /></th>
                    {ACCESS.map((item) => <th key={item}><Tlt id={`connectors.access.${item}`} /></th>)}
                </tr>
            </thead>
            <tbody>
                {CONNECTOR_ROLES.map((role) => (
                    <tr key={role}>
                        <td><Tlt id={`team.role.${role}`} /></td>
                        {ACCESS.map((item) => (
                            <td key={item}>
                                <input type="radio" name={`cn-access-${role}`} aria-label={`${getText(<Tlt id={`team.role.${role}`} />)}: ${getText(<Tlt id={`connectors.access.${item}`} />)}`} checked={access[role] === item} onChange={() => onChange({ ...access, [role]: item })} />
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
                <TagInput id={`cn-${field.key}`} values={listValues(fields[field.key])} onChange={(values) => onChange({ ...fields, [field.key]: values.join(" ") })} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} describedBy={`cn-${field.key}-hint`} />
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

//-- a list field's values as tags: Enter, space or a comma adds what is typed (a pasted list is split), × or Backspace removes
function TagInput({ id, values, onChange, placeholder, describedBy }: { id: string; values: string[]; onChange: (values: string[]) => void; placeholder: string; describedBy: string }) {
    const [draft, setDraft] = useState("");
    const add = (text: string) => {
        const added = listValues(text).filter((value) => !values.includes(value));
        if (added.length) onChange([...values, ...added]);
        setDraft("");
    };
    return (
        <div className="fin tags" onClick={(event) => (event.currentTarget.querySelector("input") as HTMLInputElement | null)?.focus()}>
            {values.map((value) => (
                <span key={value} className="tag">
                    {value}
                    <button type="button" aria-label={`${getText(<Tlt id="connectors.remove" />)} ${value}`} onClick={() => onChange(values.filter((item) => item !== value))}>×</button>
                </span>
            ))}
            <input
                id={id}
                value={draft}
                placeholder={values.length ? "" : placeholder}
                aria-describedby={describedBy}
                autoComplete="off"
                onChange={(event) => (/[\s,]/.test(event.target.value) ? add(event.target.value) : setDraft(event.target.value))}
                onKeyDown={(event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        add(draft);
                    } else if (event.key === "Backspace" && !draft && values.length) onChange(values.slice(0, -1));
                }}
                onBlur={() => draft && add(draft)}
            />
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
