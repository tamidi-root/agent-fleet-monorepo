import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import {
    CONNECTOR_CATALOG,
    CONNECTOR_ROLES,
    type CatalogEntry,
    ConnectorAccess,
    ConnectorApi,
    ConnectorAuth,
    type ConnectorInfo,
    type ConnectorListenerSecret,
    ConnectorScope,
    ConnectorStatus,
    checkConnectorDetails,
    randomBytes,
    Role,
    SLACK_APP_TOKEN,
    toBase64Url,
} from "common";

import { useIsOwner } from "../components/console-shell";
import { Loading } from "../components/loading";
import { ProjectsDialog } from "../components/projects-common";
import { notify } from "../helpers/notify";
import { sealConnector } from "../helpers/project-content";

import "./connectors.css";

//-- Connectors (design/connectors-plan.md §3): everything outside the platform the company approved its agents to use.
//-- Adding one is the owner's approval; projects then assign the ones they use, and each agent connects with its own
//-- account. Details are sealed here, in the browser.

const ACCESS = [ConnectorAccess.NONE, ConnectorAccess.READ, ConnectorAccess.READ_WRITE];

//-- the catalog's prefilled values (e.g. Slack's own MCP server)
const defaultsOf = (entry: CatalogEntry) => Object.fromEntries(entry.fields.flatMap((field) => (field.default ? [[field.key, field.default]] : [])));

function AddConnectorDialog({ onClose, onDone }: { onClose: () => void; onDone: (connector: ConnectorInfo) => void }) {
    const [catalogId, setCatalogId] = useState(CONNECTOR_CATALOG[0].id);
    const entry = CONNECTOR_CATALOG.find((item) => item.id === catalogId) || CONNECTOR_CATALOG[0];
    const [name, setName] = useState("");
    const [fields, setFields] = useState<Record<string, string>>(() => defaultsOf(entry));
    const [scope, setScope] = useState(entry.scope);
    const [auth, setAuth] = useState(entry.auth);
    const [credential, setCredential] = useState("");
    //-- a listening connector's app token (Slack): optional here, added on its page later too
    const [appToken, setAppToken] = useState("");
    const [access, setAccess] = useState(entry.access);
    const [saving, setSaving] = useState(false);

    const pick = (id: string) => {
        const next = CONNECTOR_CATALOG.find((item) => item.id === id);
        if (!next) return;
        setCatalogId(id);
        setScope(next.scope);
        setAuth(next.auth);
        setAccess(next.access);
        setFields(defaultsOf(next));
    };

    const checked = checkConnectorDetails(entry, fields);
    const listens = !!entry.listener && auth !== ConnectorAuth.SHARED;
    const appTokenBad = listens && !!appToken.trim() && !SLACK_APP_TOKEN.test(appToken.trim());
    const ready = !!name.trim() && "details" in checked && (auth !== ConnectorAuth.SHARED || !!credential.trim()) && !appTokenBad;

    const save = async () => {
        if (!ready || saving || !("details" in checked)) return;
        setSaving(true);
        try {
            const ref = toBase64Url(randomBytes(16)).slice(0, 22);
            const created = await getAPI(ConnectorApi).create({
                ref,
                name: name.trim(),
                catalogId,
                scope,
                auth,
                secretaryAccess: access[Role.SECRETARY],
                pmAccess: access[Role.PROJECT_MANAGER],
                engineerAccess: access[Role.ENGINEER],
                details: await sealConnector(ref, "details", checked.details),
                ...(auth === ConnectorAuth.SHARED && { secret: await sealConnector(ref, "secret", { credential: credential.trim() }) }),
                ...(listens && appToken.trim() && { secret: await sealConnector(ref, "secret", { appToken: appToken.trim() } satisfies ConnectorListenerSecret) }),
            });
            if (!created) return;
            onDone(created);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="cn-h" width={640} onClose={onClose}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl"><Tlt id="connectors.title" /></span>
                    <h2 id="cn-h" className="mono" style={{ margin: 0, fontSize: 20, fontWeight: 500 }}><Tlt id="connectors.add.title" /></h2>
                    <p className="help" style={{ margin: 0 }}><Tlt id="connectors.add.help" /></p>
                </div>
                <div role="radiogroup" aria-label={getText(<Tlt id="connectors.add.kind" />)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {CONNECTOR_CATALOG.map((item) => (
                        <button key={item.id} className={`chip ${item.id === catalogId ? "on" : ""}`} type="button" role="radio" aria-checked={item.id === catalogId} onClick={() => pick(item.id)}>
                            <Tlt id={`connectors.catalog.${item.id}`} />
                        </button>
                    ))}
                </div>
                <span className="help"><Tlt id={`connectors.catalog.${entry.id}Help`} /></span>
                <div className="f">
                    <label className="lbl" htmlFor="cn-name"><Tlt id="connectors.add.name" /></label>
                    <input className="fin" id="cn-name" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.name`} />)} />
                </div>
                {entry.fields.map((field) => (
                    <div className="f" key={field.key}>
                        <label className="lbl" htmlFor={`cn-${field.key}`}><Tlt id={`connectors.field.${field.key}`} />{field.required ? "" : ` ${getText(<Tlt id="connectors.optional" />)}`}</label>
                        {field.kind === "text" && field.key === "notes" ? (
                            <textarea className="fin" id={`cn-${field.key}`} value={fields[field.key] || ""} onChange={(event) => setFields({ ...fields, [field.key]: event.target.value })} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} aria-describedby={`cn-${field.key}-hint`} style={{ height: 72, padding: "10px 12px" }} />
                        ) : (
                            <input className="fin" id={`cn-${field.key}`} value={fields[field.key] || ""} onChange={(event) => setFields({ ...fields, [field.key]: event.target.value })} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)} aria-describedby={`cn-${field.key}-hint`} autoComplete="off" style={{ fontFamily: '"JetBrains Mono", monospace' }} />
                        )}
                        {/* what to put there, and where to find it; once something is typed that isn't it, what's wrong */}
                        {"field" in checked && checked.field === field.key && fields[field.key]?.trim() ? (
                            <span className="help" id={`cn-${field.key}-hint`} role="alert" style={{ color: "var(--danger)" }}><Tlt id={`connectors.invalid.${entry.id}.${field.key}`} /></span>
                        ) : (
                            <span className="help" id={`cn-${field.key}-hint`}><Tlt id={`connectors.hint.${entry.id}.${field.key}`} /></span>
                        )}
                    </div>
                ))}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12 }}>
                    {CONNECTOR_ROLES.map((role) => (
                        <div className="f" key={role}>
                            <label className="lbl" htmlFor={`cn-${role}`}><Tlt id={`team.role.${role}`} /></label>
                            <select className="fin" id={`cn-${role}`} value={access[role]} onChange={(event) => setAccess({ ...access, [role]: ACCESS.find((item) => item === event.target.value) || ConnectorAccess.NONE })}>
                                {ACCESS.map((item) => <option key={item} value={item}>{getText(<Tlt id={`connectors.access.${item}`} />)}</option>)}
                            </select>
                        </div>
                    ))}
                </div>
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                    {[ConnectorScope.PROJECTS, ConnectorScope.COMPANY].map((item) => (
                        <label key={item} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <input type="radio" name="cn-scope" checked={scope === item} onChange={() => setScope(item)} />
                            <span className="help"><Tlt id={`connectors.scope.${item}`} /></span>
                        </label>
                    ))}
                </div>
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                    {[ConnectorAuth.PER_AGENT, ConnectorAuth.SHARED].map((item) => (
                        <label key={item} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <input type="radio" name="cn-auth" checked={auth === item} onChange={() => setAuth(item)} />
                            <span className="help"><Tlt id={`connectors.auth.${item}`} /></span>
                        </label>
                    ))}
                </div>
                {auth === ConnectorAuth.SHARED && (
                    <div className="f">
                        <label className="lbl" htmlFor="cn-secret"><Tlt id="connectors.add.credential" /></label>
                        <input className="fin" id="cn-secret" type="password" value={credential} onChange={(event) => setCredential(event.target.value)} autoComplete="off" />
                    </div>
                )}
                {listens && (
                    <div className="f">
                        <label className="lbl" htmlFor="cn-app-token"><Tlt id="connectors.slackToken.label" /> {getText(<Tlt id="connectors.optional" />)}</label>
                        <input className="fin" id="cn-app-token" type="password" value={appToken} onChange={(event) => setAppToken(event.target.value)} autoComplete="off" aria-describedby="cn-app-token-hint" style={{ fontFamily: '"JetBrains Mono", monospace' }} />
                        {appTokenBad ? (
                            <span className="help" id="cn-app-token-hint" role="alert" style={{ color: "var(--danger)" }}><Tlt id="connectors.slackToken.invalid" /></span>
                        ) : (
                            <span className="help" id="cn-app-token-hint"><Tlt id="connectors.slackToken.hint" /></span>
                        )}
                    </div>
                )}
                {scope === ConnectorScope.PROJECTS && <span className="meta"><Tlt id="connectors.add.assignLater" /></span>}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                    <button className="btn ghost" type="button" onClick={onClose}><Tlt id="connectors.cancel" /></button>
                    <button className="btn primary" type="button" onClick={save} disabled={!ready || saving}><Tlt id="connectors.add.submit" /></button>
                </div>
        </ProjectsDialog>
    );
}

export default function ConnectorsPage() {
    const navigator = useNavigator();
    const owner = useIsOwner();
    const [connectors, setConnectors] = useState<ConnectorInfo[]>();
    const [adding, setAdding] = useState(false);

    useEffect(() => {
        void (async () => setConnectors((await getAPI(ConnectorApi).list())?.connectors || []))();
    }, []);

    return (
        <div className="pg-connectors af-page" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500 }}><Tlt id="connectors.title" /></h1>
                    <p className="help" style={{ margin: 0 }}><Tlt id="connectors.intro" /></p>
                </div>
                {owner && <button className="btn primary" type="button" onClick={() => setAdding(true)}><Tlt id="connectors.addButton" /></button>}
            </div>
            {!connectors ? (
                <Loading page />
            ) : !connectors.length ? (
                <section className="panel"><p className="help" style={{ margin: 0 }}><Tlt id="connectors.empty" /></p></section>
            ) : (
                <section className="panel" style={{ padding: 0, gap: 0, overflowX: "auto" }}>
                    <table>
                        <thead>
                            <tr>
                                <th><Tlt id="connectors.col.name" /></th>
                                <th><Tlt id="connectors.col.kind" /></th>
                                <th><Tlt id="connectors.col.where" /></th>
                                <th><Tlt id="connectors.col.connected" /></th>
                                <th><Tlt id="connectors.col.status" /></th>
                            </tr>
                        </thead>
                        <tbody>
                            {connectors.map((connector) => (
                                <tr key={connector.id} data-testid="connector-row" style={{ cursor: "pointer" }} onClick={() => navigator.navigate(`/connectors/${connector.id}`)}>
                                    <td>
                                        <a href={`/connectors/${connector.id}`} onClick={(event) => event.preventDefault()} style={{ fontWeight: 600 }}>{connector.name}</a>
                                    </td>
                                    <td className="meta"><Tlt id={`connectors.kind.${connector.kind}`} /></td>
                                    <td className="meta">{connector.scope === ConnectorScope.COMPANY ? <Tlt id="connectors.scope.COMPANY" /> : connector.projectIds.length === 1 ? <Tlt id="connectors.project" /> : <Tlt id="connectors.projects" data={{ count: String(connector.projectIds.length) }} />}</td>
                                    <td className="meta"><Tlt id="connectors.connectedOf" data={{ connected: String(connector.connected), allowed: String(connector.allowed) }} /></td>
                                    <td><span className={`b ${connector.status === ConnectorStatus.ACTIVE ? "okb" : "off"}`}><span className="d" /><Tlt id={`connectors.status.${connector.status}`} /></span></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}
            {adding && (
                <AddConnectorDialog
                    onClose={() => setAdding(false)}
                    onDone={(created) => {
                        setAdding(false);
                        notify({ message: getText(<Tlt id="connectors.added" data={{ name: created.name }} />), kind: "ok" });
                        navigator.navigate(`/connectors/${created.id}`);
                    }}
                />
            )}
        </div>
    );
}

