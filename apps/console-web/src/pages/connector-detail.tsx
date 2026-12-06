import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import {
    type CatalogEntry,
    catalogEntry,
    checkConnectorDetails,
    type ConnectionInfo,
    type ConnectorAccessMap,
    ConnectorApi,
    type ConnectorClient,
    type ConnectorInfo,
    ConnectorKind,
    ConnectorRequestKind,
    ConnectorRequestStatus,
    ConnectorScope,
    ConnectorStatus,
    formatDate,
    ProjectApi,
    type RegisterClientInput,
    Role,
    SignInState,
    type TeamAgent,
} from "common";

import { AccessTable, ConnectorFields, SignInSetup, Tags } from "../components/connector-form";
import { useIsOwner } from "../components/console-shell";
import { Loading } from "../components/loading";
import { ProjectsDialog } from "../components/projects-common";
import { ConfirmDialog } from "../components/projects-dialogs";
import { askSecretary, findSecretary, openConnectorClient, openRequestOutput, QUICK_WAIT_MS, redirectUri, sealConnectorClient, SecretaryUnreachable, startSignIn, clearSignInError, readSignInError, waitForRequest } from "../helpers/connector-sign-in";
import { notify } from "../helpers/notify";
import { openConnectorDetails, sealConnector } from "../helpers/project-content";

import "./connectors.css";

//-- the one-time rules on main per code host (connectors.setup.<kind>.<n>)
const RULES_STEPS: Partial<Record<ConnectorKind, number>> = { [ConnectorKind.GITHUB]: 4, [ConnectorKind.AZURE_DEVOPS]: 3 };

//-- Change a connector: its name, who may use it, its details and (the tenant owner's own app) its sign-in client. A
//-- client secret left empty stays as it is: it is never shown again, only replaced.
function EditConnectorDialog({
    connector,
    details,
    client,
    secretary,
    onClose,
    onDone,
}: {
    connector: ConnectorInfo;
    details: Record<string, string>;
    client?: ConnectorClient;
    secretary?: TeamAgent | null;
    onClose: () => void;
    onDone: (connector: ConnectorInfo, details: Record<string, string>, client?: ConnectorClient) => void;
}) {
    const entry = catalogEntry(connector.catalogId);
    const [name, setName] = useState(connector.name);
    //-- the client's fields shown beside the details, its secrets empty
    const [fields, setFields] = useState<Record<string, string>>(() => ({
        ...details,
        ...Object.fromEntries(Object.entries(client || {}).filter((item): item is [string, string] => typeof item[1] === "string" && !!entry?.fields.some((field) => field.key === item[0] && field.part === "client" && field.kind !== "secret"))),
    }));
    const [access, setAccess] = useState<ConnectorAccessMap>({ [Role.SECRETARY]: connector.secretaryAccess, [Role.PROJECT_MANAGER]: connector.pmAccess, [Role.ENGINEER]: connector.engineerAccess });
    const [saving, setSaving] = useState(false);
    if (!entry) return null;

    const ownClient = entry.signIn?.client === "owner";
    const checked = checkConnectorDetails(entry, fields, "details");
    //-- a secret left empty keeps the current one
    const clientFields = { ...Object.fromEntries(entry.fields.filter((field) => field.kind === "secret" && client?.[field.key]).map((field) => [field.key, client?.[field.key]])), ...Object.fromEntries(Object.entries(fields).filter((item) => item[1].trim())) };
    const clientChecked = checkConnectorDetails(entry, clientFields, "client");
    //-- an unreadable client can only be replaced whole
    const ready = !!name.trim() && "details" in checked && (!ownClient || "details" in clientChecked);

    const save = async () => {
        if (!ready || saving || !("details" in checked)) return;
        setSaving(true);
        try {
            const nextClient = ownClient && "details" in clientChecked ? { ...client, clientId: "", ...clientChecked.details } : undefined;
            const changed = !!nextClient && JSON.stringify(nextClient) !== JSON.stringify(client);
            if (changed && !secretary) {
                notify({ message: getText(<Tlt id="connectors.signIn.noSecretary" />), kind: "error" });
                return;
            }
            const updated = await getAPI(ConnectorApi).update(connector.id, {
                name: name.trim(),
                secretaryAccess: access[Role.SECRETARY],
                pmAccess: access[Role.PROJECT_MANAGER],
                engineerAccess: access[Role.ENGINEER],
                details: await sealConnector(connector.ref, checked.details),
                ...(changed && nextClient && secretary && { client: await sealConnectorClient(connector.ref, nextClient, secretary.id) }),
            });
            if (updated) onDone(updated, checked.details, nextClient || client);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="ce-h" width={640} onClose={onClose}>
            <h2 id="ce-h" className="mono" style={{ margin: 0, fontSize: 20, fontWeight: 500 }}><Tlt id="connectors.edit.title" data={{ name: connector.name }} /></h2>
            <div className="f">
                <label className="lbl" htmlFor="cn-name"><Tlt id="connectors.add.name" /></label>
                <input className="fin" id="cn-name" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} />
            </div>
            <ConnectorFields entry={entry} fields={fields} checked={checked} onChange={setFields} />
            {ownClient && (
                <>
                    <SignInSetup entry={entry} />
                    <ConnectorFields entry={entry} part="client" fields={fields} checked={clientChecked} keep={!!client} onChange={setFields} />
                </>
            )}
            <span className="lbl"><Tlt id="connectors.add.step.who" /></span>
            <AccessTable entry={entry} access={access} onChange={setAccess} />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="connectors.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!ready || saving}><Tlt id="connectors.edit.save" /></button>
            </div>
        </ProjectsDialog>
    );
}

const stateBadge = (state: SignInState) => (state === SignInState.SIGNED_IN ? "okb" : state === SignInState.WAITING ? "idle" : "pend");

//-- One connector: its sealed details (opened here), its sign-in, who may use it, the projects using it, and which
//-- agents have connected with the shared token (as their runtimes report it).
export default function ConnectorDetailPage() {
    const navigator = useNavigator();
    const id = String(navigator.getParams().id || "");
    const owner = useIsOwner();
    const [connector, setConnector] = useState<ConnectorInfo | null>();
    const [details, setDetails] = useState<Record<string, string>>();
    const [client, setClient] = useState<ConnectorClient>();
    const [secretary, setSecretary] = useState<TeamAgent | null>();
    const [connections, setConnections] = useState<ConnectionInfo[]>([]);
    const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
    const [removing, setRemoving] = useState(false);
    const [editing, setEditing] = useState(false);
    const [busy, setBusy] = useState(false);
    const [signingIn, setSigningIn] = useState(false);
    //-- why the last sign-in didn't finish (here or on the callback page)
    const [signInError, setSignInError] = useState(() => readSignInError(id));

    useEffect(() => clearSignInError(id), [id]);

    useEffect(() => {
        void (async () => {
            const [list, links, all, keeper] = await Promise.all([
                getAPI(ConnectorApi).list(),
                getAPI(ConnectorApi)
                    .connections(id)
                    .catch(() => undefined),
                getAPI(ProjectApi).listProjects(),
                findSecretary().catch(() => undefined),
            ]);
            const found = list?.connectors.find((item) => item.id === id);
            setConnector(found || null);
            setConnections(links?.connections || []);
            setProjects((all?.projects || []).map((project) => ({ id: project.id, name: project.name })));
            setSecretary(keeper || null);
            if (found) setDetails(await openConnectorDetails(found.ref, found.details));
            if (found?.client) setClient(await openConnectorClient(found.ref, found.client));
        })();
    }, [id]);

    if (connector === undefined)
        return (
            <div className="af-page">
                <Loading page />
            </div>
        );
    if (connector === null)
        return (
            <div className="af-page">
                <p className="help">
                    <Tlt id="connectors.notFound" />
                </p>
            </div>
        );

    const entry = catalogEntry(connector.catalogId);
    const used = projects.filter((project) => connector.projectIds.includes(project.id));
    const setStatus = async (status: ConnectorStatus) => {
        setBusy(true);
        try {
            const updated = await getAPI(ConnectorApi).update(connector.id, { status });
            if (updated) setConnector(updated);
        } finally {
            setBusy(false);
        }
    };
    const remove = async () => {
        if (await getAPI(ConnectorApi).remove(connector.id)) {
            notify({ message: getText(<Tlt id="connectors.removed" data={{ name: connector.name }} />), kind: "ok" });
            navigator.navigate("/connectors");
        }
    };

    //-- the client to sign in with: the tenant owner's own app, or one the secretary registers (once)
    const signInClient = async (spec: NonNullable<CatalogEntry["signIn"]>, keeper: TeamAgent): Promise<ConnectorClient | string> => {
        if (client) return client;
        if (spec.client === "owner") return getText(<Tlt id="connectors.signIn.noClient" />);
        const input: RegisterClientInput = { redirectUri: redirectUri() };
        const created = await askSecretary(connector, keeper.id, ConnectorRequestKind.REGISTER, { input });
        if (!created) return "";
        const request = await waitForRequest(connector.id, created, QUICK_WAIT_MS);
        if (request.status === ConnectorRequestStatus.FAILED) return request.error || getText(<Tlt id="connectors.signIn.failed" />);
        if (request.status !== ConnectorRequestStatus.DONE) return getText(<Tlt id="connectors.signIn.offline" />);
        const output = await openRequestOutput(connector.ref, request, keeper.id).catch(() => undefined);
        const registered = output && typeof output === "object" && "clientId" in output && typeof output.clientId === "string" && "authorizeUrl" in output && typeof output.authorizeUrl === "string" ? { clientId: output.clientId, authorizeUrl: output.authorizeUrl } : undefined;
        return registered || getText(<Tlt id="connectors.signIn.failed" />);
    };

    const signIn = async () => {
        if (!entry?.signIn || !secretary || signingIn) return;
        setSigningIn(true);
        setSignInError("");
        try {
            const using = await signInClient(entry.signIn, secretary);
            if (typeof using === "string") {
                setSignInError(using);
                return;
            }
            if (!(await startSignIn({ entry, connector, details: details || {}, client: using }))) setSignInError(getText(<Tlt id="connectors.signIn.failed" />));
            //-- the page is leaving for the provider's sign-in
            else return;
        } catch (error) {
            setSignInError(getText(<Tlt id={error instanceof SecretaryUnreachable ? "connectors.signIn.noKey" : "connectors.signIn.failed"} />));
        } finally {
            setSigningIn(false);
        }
    };

    return (
        <div className="pg-connectors af-page" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl">
                        <a
                            href="/connectors"
                            onClick={(event) => {
                                event.preventDefault();
                                navigator.navigate("/connectors");
                            }}
                            style={{ color: "var(--ink-muted)", textDecoration: "none" }}
                        >
                            <Tlt id="connectors.title" />
                        </a>{" "}
                        / {connector.name}
                    </span>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500 }}>
                        {connector.name}{" "}
                        <span className={`b ${connector.status === ConnectorStatus.ACTIVE ? "okb" : "off"}`} style={{ fontSize: 12, verticalAlign: "middle" }}>
                            <span className="d" />
                            <Tlt id={`connectors.status.${connector.status}`} />
                        </span>
                    </h1>
                    <span className="meta">
                        <Tlt id={`connectors.kind.${connector.kind}`} />
                    </span>
                </div>
                {owner && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button className="btn secondary" type="button" disabled={(!!connector.details && !details) || secretary === undefined} onClick={() => setEditing(true)}>
                            <Tlt id="connectors.edit.open" />
                        </button>
                        {connector.status === ConnectorStatus.ACTIVE ? (
                            <button className="btn secondary" type="button" disabled={busy} onClick={() => setStatus(ConnectorStatus.PAUSED)}>
                                <Tlt id="connectors.pause" />
                            </button>
                        ) : (
                            <button className="btn secondary" type="button" disabled={busy} onClick={() => setStatus(ConnectorStatus.ACTIVE)}>
                                <Tlt id="connectors.resume" />
                            </button>
                        )}
                        <button className="btn danger" type="button" onClick={() => setRemoving(true)}>
                            <Tlt id="connectors.remove" />
                        </button>
                    </div>
                )}
            </div>

            {entry?.signIn && (
                <section className="panel" aria-labelledby="cn-signin" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                        <h2 id="cn-signin" className="lbl" style={{ margin: 0 }}>
                            <Tlt id="connectors.signIn.title" />
                        </h2>
                        {owner && (
                            <button className={`btn ${connector.signInState === SignInState.SIGNED_IN ? "secondary" : "primary"}`} type="button" onClick={signIn} disabled={signingIn || !secretary || (entry.signIn.client === "owner" && !client)}>
                                <Tlt id={signingIn ? "connectors.signIn.starting" : connector.signInState === SignInState.NOT_SIGNED_IN ? "connectors.signIn.button" : "connectors.signIn.again"} />
                            </button>
                        )}
                    </div>
                    <div className="kv">
                        <span className="meta">
                            <Tlt id="connectors.signIn.state" />
                        </span>
                        <span>
                            <span className={`b ${stateBadge(connector.signInState)}`}>
                                <span className="d" />
                                <Tlt id={`connectors.signIn.state.${connector.signInState}`} />
                            </span>
                        </span>
                    </div>
                    {connector.signInState === SignInState.SIGNED_IN && connector.tokenExpiresAt && (
                        <div className="kv">
                            <span className="meta">
                                <Tlt id="connectors.signIn.expires" />
                            </span>
                            <span>{formatDate(connector.tokenExpiresAt)}</span>
                        </div>
                    )}
                    {secretary === null && (
                        <span className="help">
                            <Tlt id="connectors.signIn.noSecretary" />
                        </span>
                    )}
                    {entry.signIn.client === "owner" && connector.client && !client && (
                        <span className="help">
                            <Tlt id="connectors.signIn.clientUnreadable" />
                        </span>
                    )}
                    {signInError && (
                        <span className="help" role="alert" style={{ color: "var(--danger)" }}>
                            {signInError}
                        </span>
                    )}
                </section>
            )}

            <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <h2 className="lbl" style={{ margin: 0 }}>
                    <Tlt id="connectors.detail.details" />
                </h2>
                {connector.details && !details && (
                    <span className="help">
                        <Tlt id="connectors.detail.unreadable" />
                    </span>
                )}
                {details &&
                    Object.entries(details).map(([key, value]) => (
                        <div key={key} className="kv">
                            <span className="meta">
                                <Tlt id={`connectors.field.${key}`} />
                            </span>
                            {entry?.fields.find((field) => field.key === key)?.list ? (
                                <Tags value={value} />
                            ) : (
                                <span className="mono" style={{ fontSize: 13 }}>
                                    {value}
                                </span>
                            )}
                        </div>
                    ))}
                {entry?.signIn?.client === "owner" &&
                    client &&
                    entry.fields
                        .filter((field) => field.part === "client" && field.kind !== "secret" && client[field.key])
                        .map((field) => (
                            <div key={field.key} className="kv">
                                <span className="meta">
                                    <Tlt id={`connectors.field.${field.key}`} />
                                </span>
                                <span className="mono" style={{ fontSize: 13 }}>
                                    {client[field.key]}
                                </span>
                            </div>
                        ))}
                <div className="kv">
                    <span className="meta">
                        <Tlt id="connectors.detail.where" />
                    </span>
                    <span>{connector.scope === ConnectorScope.COMPANY ? <Tlt id="connectors.scope.COMPANY" /> : used.map((project) => project.name).join(", ") || <Tlt id="connectors.detail.noProjects" />}</span>
                </div>
                <div className="kv">
                    <span className="meta">
                        <Tlt id="connectors.detail.access" />
                    </span>
                    <span>
                        <Tlt id="team.role.SECRETARY" />: <Tlt id={`connectors.access.${connector.secretaryAccess}`} /> · <Tlt id="team.role.PROJECT_MANAGER" />: <Tlt id={`connectors.access.${connector.pmAccess}`} /> · <Tlt id="team.role.ENGINEER" />:{" "}
                        <Tlt id={`connectors.access.${connector.engineerAccess}`} />
                    </span>
                </div>
            </section>

            {owner && RULES_STEPS[connector.kind] && (
                <section className="panel" aria-labelledby="cn-setup">
                    <h2 id="cn-setup" className="lbl" style={{ margin: 0 }}>
                        <Tlt id="connectors.setup.title" />
                    </h2>
                    <ol className="help" style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>
                        {Array.from({ length: RULES_STEPS[connector.kind] || 0 }, (_, index) => (
                            <li key={index}>
                                <Tlt id={`connectors.setup.${connector.kind}.${index + 1}`} />
                            </li>
                        ))}
                    </ol>
                </section>
            )}

            <section className="panel" style={{ padding: 0, gap: 0, overflowX: "auto" }} aria-labelledby="cn-conn">
                <h2 id="cn-conn" className="lbl" style={{ margin: 0, padding: "16px 20px" }}>
                    <Tlt id="connectors.detail.connections" data={{ connected: String(connector.connected), allowed: String(connector.allowed) }} />
                </h2>
                {!connections.length ? (
                    <p className="help" style={{ margin: 0, padding: "0 20px 20px" }}>
                        <Tlt id="connectors.detail.noAgents" />
                    </p>
                ) : (
                    <table>
                        <tbody>
                            {connections.map((connection) => (
                                <tr key={connection.agentId} data-testid="connection-row">
                                    <td style={{ fontWeight: 600 }}>{connection.agentName}</td>
                                    <td className="meta">
                                        <Tlt id={`team.role.${connection.role}`} />
                                    </td>
                                    <td>
                                        <span className={`b ${connection.status === "CONNECTED" ? "okb" : connection.status === "FAILED" || connection.status === "REVOKED" ? "off" : "idle"}`}>
                                            <span className="d" />
                                            <Tlt id={`connectors.connection.${connection.status || "NONE"}`} />
                                        </span>
                                    </td>
                                    <td className="meta">
                                        {connection.lastUsedAt ? (
                                            <Tlt id="connectors.detail.lastUsed" data={{ date: formatDate(connection.lastUsedAt) }} />
                                        ) : connection.connectedAt ? (
                                            <Tlt id="connectors.detail.since" data={{ date: formatDate(connection.connectedAt) }} />
                                        ) : (
                                            ""
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </section>

            {editing && (
                <EditConnectorDialog
                    connector={connector}
                    details={details || {}}
                    client={client}
                    secretary={secretary}
                    onClose={() => setEditing(false)}
                    onDone={(updated, saved, savedClient) => {
                        setConnector(updated);
                        setDetails(saved);
                        setClient(savedClient);
                        setEditing(false);
                        notify({ message: getText(<Tlt id="connectors.edit.saved" data={{ name: updated.name }} />), kind: "ok" });
                    }}
                />
            )}
            {removing && (
                <ConfirmDialog
                    label={<Tlt id="connectors.title" />}
                    title={<Tlt id="connectors.removeTitle" data={{ name: connector.name }} />}
                    body={<Tlt id="connectors.removeBody" />}
                    confirm={<Tlt id="connectors.remove" />}
                    onConfirm={remove}
                    onClose={() => setRemoving(false)}
                />
            )}
        </div>
    );
}
