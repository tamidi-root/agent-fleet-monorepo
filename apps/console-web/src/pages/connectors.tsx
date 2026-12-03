import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import {
    CONNECTOR_CHOICES,
    CONNECTOR_ROLES,
    type CatalogEntry,
    ConnectorAccess,
    ConnectorApi,
    ConnectorAuth,
    ConnectorKind,
    type ConnectorInfo,
    type ConnectorListenerSecret,
    ConnectorScope,
    ConnectorStatus,
    checkConnectorDetails,
    ProjectApi,
    randomBytes,
    Role,
    SLACK_APP_TOKEN,
    toBase64Url,
} from "common";

import { ConnectorIcon } from "../components/connector-icon";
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

const STEPS = ["kind", "where", "who", "details"] as const;

function AddConnectorDialog({ onClose, onDone }: { onClose: () => void; onDone: (connector: ConnectorInfo) => void }) {
    const [step, setStep] = useState(0);
    const [catalogId, setCatalogId] = useState(CONNECTOR_CHOICES[0].id);
    const entry = CONNECTOR_CHOICES.find((item) => item.id === catalogId) || CONNECTOR_CHOICES[0];
    const [name, setName] = useState("");
    const [fields, setFields] = useState<Record<string, string>>(() => defaultsOf(entry));
    const [scope, setScope] = useState(entry.scope);
    const [projectId, setProjectId] = useState("");
    const [projects, setProjects] = useState<{ id: string; name: string }[]>();
    const [auth, setAuth] = useState(entry.auth);
    const [credential, setCredential] = useState("");
    //-- a listening connector's app token (Slack): optional here, added on its page later too
    const [appToken, setAppToken] = useState("");
    const [access, setAccess] = useState(entry.access);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        void (async () => setProjects(((await getAPI(ProjectApi).listProjects())?.projects || []).map((project) => ({ id: project.id, name: project.name }))))();
    }, []);

    const pick = (id: string) => {
        const next = CONNECTOR_CHOICES.find((item) => item.id === id);
        if (!next) return;
        setCatalogId(id);
        setScope(next.scope);
        setAuth(next.auth);
        setAccess(next.access);
        setFields(defaultsOf(next));
        setCredential("");
    };

    const checked = checkConnectorDetails(entry, fields);
    //-- only a generic MCP server may go either way; the others have one way that works
    const authChoice = entry.kind === ConnectorKind.MCP;
    const listens = !!entry.listener && auth !== ConnectorAuth.SHARED;
    const appTokenBad = listens && !!appToken.trim() && !SLACK_APP_TOKEN.test(appToken.trim());
    const stepReady = [
        true,
        scope === ConnectorScope.COMPANY || !!projectId,
        CONNECTOR_ROLES.some((role) => access[role] !== ConnectorAccess.NONE),
        !!name.trim() && "details" in checked && (auth !== ConnectorAuth.SHARED || !!credential.trim()) && !appTokenBad,
    ];
    const last = step === STEPS.length - 1;

    const save = async () => {
        if (!stepReady.every(Boolean) || saving || !("details" in checked)) return;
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
            if (scope === ConnectorScope.PROJECTS && projectId) await getAPI(ProjectApi).addConnector(projectId, { connectorId: created.id });
            onDone(created);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="cn-h" width={640} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="connectors.add.stepOf" data={{ step: String(step + 1), total: String(STEPS.length) }} /></span>
                <h2 id="cn-h" className="mono" style={{ margin: 0, fontSize: 20, fontWeight: 500 }}><Tlt id={`connectors.add.step.${STEPS[step]}`} /></h2>
            </div>
            {step === 0 && (
                <>
                    <div className="kinds" role="radiogroup" aria-label={getText(<Tlt id="connectors.add.kind" />)}>
                        {CONNECTOR_CHOICES.map((item) => (
                            <button key={item.id} className={`kind ${item.id === catalogId ? "on" : ""}`} type="button" role="radio" aria-checked={item.id === catalogId} onClick={() => pick(item.id)}>
                                <ConnectorIcon kind={item.kind} size={28} />
                                <Tlt id={`connectors.catalog.${item.id}`} />
                            </button>
                        ))}
                    </div>
                </>
            )}
            {step === 1 && (
                <>
                    <div role="radiogroup" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {[ConnectorScope.COMPANY, ConnectorScope.PROJECTS].map((item) => (
                            <label key={item} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                <input type="radio" name="cn-scope" checked={scope === item} onChange={() => setScope(item)} />
                                <span><Tlt id={`connectors.where.${item}`} /></span>
                            </label>
                        ))}
                    </div>
                    {scope === ConnectorScope.PROJECTS && (
                        <div className="f">
                            <label className="lbl" htmlFor="cn-project"><Tlt id="connectors.add.project" /></label>
                            <select className="fin" id="cn-project" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                                <option value="">{getText(<Tlt id="connectors.add.pickProject" />)}</option>
                                {(projects || []).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                            </select>
                        </div>
                    )}
                </>
            )}
            {step === 2 && (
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
                                        <input type="radio" name={`cn-access-${role}`} aria-label={`${getText(<Tlt id={`team.role.${role}`} />)}: ${getText(<Tlt id={`connectors.access.${item}`} />)}`} checked={access[role] === item} onChange={() => setAccess({ ...access, [role]: item })} />
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {step === 3 && (
                <>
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
                    {authChoice && (
                        <div role="radiogroup" style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                            {[ConnectorAuth.PER_AGENT, ConnectorAuth.SHARED].map((item) => (
                                <label key={item} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                                    <input type="radio" name="cn-auth" checked={auth === item} onChange={() => setAuth(item)} />
                                    <span className="help"><Tlt id={`connectors.auth.${item}`} /></span>
                                </label>
                            ))}
                        </div>
                    )}
                    {auth === ConnectorAuth.SHARED && (
                        <div className="f">
                            <label className="lbl" htmlFor="cn-secret"><Tlt id={`connectors.credential.${entry.id}`} /></label>
                            <input className="fin" id="cn-secret" type="password" value={credential} onChange={(event) => setCredential(event.target.value)} autoComplete="off" aria-describedby="cn-secret-hint" />
                            <span className="help" id="cn-secret-hint"><Tlt id={`connectors.credentialHint.${entry.id}`} /></span>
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
                    <span className="meta"><Tlt id="connectors.add.help" /></span>
                </>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="connectors.cancel" /></button>
                {step > 0 && <button className="btn secondary" type="button" onClick={() => setStep(step - 1)}><Tlt id="connectors.add.back" /></button>}
                {last ? (
                    <button className="btn primary" type="button" onClick={save} disabled={!stepReady[step] || saving}><Tlt id="connectors.add.submit" /></button>
                ) : (
                    <button className="btn primary" type="button" onClick={() => setStep(step + 1)} disabled={!stepReady[step]}><Tlt id="connectors.add.next" /></button>
                )}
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

