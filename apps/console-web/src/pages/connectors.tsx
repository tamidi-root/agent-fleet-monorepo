import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Icon } from "ui";

import {
    CONNECTOR_CHOICES,
    CONNECTOR_ROLES,
    type CatalogEntry,
    ConnectorAccess,
    ConnectorApi,
    type ConnectorInfo,
    ConnectorScope,
    ConnectorStatus,
    checkConnectorDetails,
    ProjectApi,
    Role,
    SignInState,
    type TeamAgent,
} from "common";

import { AccessTable, ConnectorFields, SignInSetup } from "../components/connector-form";
import { ConnectorIcon } from "../components/connector-icon";
import { useIsOwner } from "../components/console-shell";
import { Loading } from "../components/loading";
import { ProjectsDialog } from "../components/projects-common";
import { findSecretary, newRef, sealConnectorClient } from "../helpers/connector-sign-in";
import { notify } from "../helpers/notify";
import { sealConnector } from "../helpers/project-content";

import "./connectors.css";

//-- Connectors (docs/connector-sign-in-plan.md): the catalog's sources the company approved its agents to use. Adding
//-- one is the owner's approval; the owner then signs in once on its page, and the secretary keeps the token. Details
//-- and the sign-in client are sealed here, in the browser.

//-- the catalog's prefilled values
const defaultsOf = (entry: CatalogEntry) => Object.fromEntries(entry.fields.flatMap((field) => (field.default ? [[field.key, field.default]] : [])));

const STEPS = ["kind", "where", "who", "details"] as const;

function AddConnectorDialog({ secretary, onClose, onDone }: { secretary: TeamAgent; onClose: () => void; onDone: (connector: ConnectorInfo) => void }) {
    const [step, setStep] = useState(0);
    const [catalogId, setCatalogId] = useState(CONNECTOR_CHOICES[0].id);
    const entry = CONNECTOR_CHOICES.find((item) => item.id === catalogId) || CONNECTOR_CHOICES[0];
    const [name, setName] = useState("");
    const [fields, setFields] = useState<Record<string, string>>(() => defaultsOf(entry));
    const [scope, setScope] = useState(entry.scope);
    const [projectId, setProjectId] = useState("");
    const [projects, setProjects] = useState<{ id: string; name: string }[]>();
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
        setAccess(next.access);
        setFields(defaultsOf(next));
    };

    const checked = checkConnectorDetails(entry, fields, "details");
    const client = checkConnectorDetails(entry, fields, "client");
    const hasClient = entry.fields.some((field) => field.part === "client");
    const stepReady = [
        true,
        scope === ConnectorScope.COMPANY || !!projectId,
        CONNECTOR_ROLES.some((role) => access[role] !== ConnectorAccess.NONE),
        !!name.trim() && "details" in checked && "details" in client,
    ];
    const last = step === STEPS.length - 1;

    const save = async () => {
        if (!stepReady.every(Boolean) || saving || !("details" in checked) || !("details" in client)) return;
        setSaving(true);
        try {
            const ref = newRef();
            const created = await getAPI(ConnectorApi).create({
                ref,
                name: name.trim(),
                catalogId,
                scope,
                auth: entry.auth,
                secretaryAccess: access[Role.SECRETARY],
                pmAccess: access[Role.PROJECT_MANAGER],
                engineerAccess: access[Role.ENGINEER],
                details: await sealConnector(ref, checked.details),
                ...(hasClient && { client: await sealConnectorClient(ref, { clientId: "", ...client.details }, secretary.id) }),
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
                <div className="kinds" role="radiogroup" aria-label={getText(<Tlt id="connectors.add.kind" />)}>
                    {CONNECTOR_CHOICES.map((item) => (
                        <button key={item.id} className={`kind ${item.id === catalogId ? "on" : ""}`} type="button" role="radio" aria-checked={item.id === catalogId} onClick={() => pick(item.id)}>
                            <ConnectorIcon kind={item.kind} size={28} />
                            <Tlt id={`connectors.catalog.${item.id}`} />
                        </button>
                    ))}
                </div>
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
            {step === 2 && <AccessTable entry={entry} access={access} onChange={setAccess} />}
            {step === 3 && (
                <>
                    <div className="f">
                        <label className="lbl" htmlFor="cn-name"><Tlt id="connectors.add.name" /></label>
                        <input className="fin" id="cn-name" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.name`} />)} />
                    </div>
                    <ConnectorFields entry={entry} fields={fields} checked={checked} onChange={setFields} />
                    <SignInSetup entry={entry} />
                    <ConnectorFields entry={entry} part="client" fields={fields} checked={client} onChange={setFields} />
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

//-- no active secretary: nobody would keep the sign-in, so a connector can't be added yet
function NoSecretaryDialog({ onClose }: { onClose: () => void }) {
    const navigator = useNavigator();
    return (
        <ProjectsDialog labelledBy="cn-ns" width={460} onClose={onClose}>
            <h2 id="cn-ns" className="mono" style={{ margin: 0, fontSize: 20, fontWeight: 500 }}><Tlt id="connectors.noSecretary.title" /></h2>
            <p className="help" style={{ margin: 0 }}><Tlt id="connectors.noSecretary.body" /></p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="connectors.cancel" /></button>
                <a className="btn primary" href="/team/hire-secretary" onClick={(event) => { event.preventDefault(); navigator.navigate("/team/hire-secretary"); }}><Tlt id="connectors.noSecretary.hire" /></a>
            </div>
        </ProjectsDialog>
    );
}

export default function ConnectorsPage() {
    const navigator = useNavigator();
    const owner = useIsOwner();
    const [connectors, setConnectors] = useState<ConnectorInfo[]>();
    const [adding, setAdding] = useState(false);
    //-- undefined while unknown, null when there's no active secretary
    const [secretary, setSecretary] = useState<TeamAgent | null>();

    useEffect(() => {
        void (async () => setConnectors((await getAPI(ConnectorApi).list())?.connectors || []))();
        void (async () => setSecretary((await findSecretary()) || null))();
    }, []);

    return (
        <div className="pg-connectors af-page" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500 }}><Tlt id="connectors.title" /></h1>
                    <p className="help" style={{ margin: 0 }}><Tlt id="connectors.intro" /></p>
                </div>
                {owner && <button className="btn primary" type="button" onClick={() => setAdding(true)} disabled={secretary === undefined}><Tlt id="connectors.addButton" /></button>}
            </div>
            {!connectors ? (
                <Loading page />
            ) : !connectors.length ? (
                <section className="panel" style={{ alignItems: "center", gap: 16, padding: "40px 16px", textAlign: "center" }}>
                    <Icon name="connectors" size={64} strokeWidth={1.25} color="var(--ink-faint)" />
                    <p className="help" style={{ margin: 0 }}><Tlt id="connectors.empty" /></p>
                </section>
            ) : (
                <section className="panel" style={{ padding: 0, gap: 0, overflowX: "auto" }}>
                    <table>
                        <thead>
                            <tr>
                                <th><Tlt id="connectors.col.name" /></th>
                                <th><Tlt id="connectors.col.kind" /></th>
                                <th><Tlt id="connectors.col.where" /></th>
                                <th><Tlt id="connectors.col.signIn" /></th>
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
                                    <td><span className={`b ${connector.signInState === SignInState.SIGNED_IN ? "okb" : connector.signInState === SignInState.WAITING ? "idle" : "pend"}`}><span className="d" /><Tlt id={`connectors.signIn.state.${connector.signInState}`} /></span></td>
                                    <td><span className={`b ${connector.status === ConnectorStatus.ACTIVE ? "okb" : "off"}`}><span className="d" /><Tlt id={`connectors.status.${connector.status}`} /></span></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}
            {adding && secretary === null && <NoSecretaryDialog onClose={() => setAdding(false)} />}
            {adding && secretary && (
                <AddConnectorDialog
                    secretary={secretary}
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

