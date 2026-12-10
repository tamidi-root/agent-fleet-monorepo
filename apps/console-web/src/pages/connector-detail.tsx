import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Fields } from "ui";

import {
    catalogEntry,
    isGivenPerAgent,
    checkConnectorDetails,
    type ConnectionInfo,
    type ConnectorAccessMap,
    ConnectorApi,
    type ConnectorClient,
    type ConnectorInfo,
    ConnectorKind,
    ConnectorRequestKind,
    ConnectorRequestStatus,
    ConnectorStatus,
    type DeviceSignInOutput,
    formatDate,
    mailProviderOfHost,
    ProjectApi,
    type RegisterClientInput,
    Role,
    SignInState,
    type TeamAgent,
} from "common";

import { AccessBadge, AccessTable, ConnectorFields, ImapFields, Tags } from "../components/connector-form";
import { ConnectorSignInDialog } from "../components/connector-sign-in-dialog";
import { useIsOwner } from "../components/console-shell";
import { Loading } from "../components/loading";
import { ProjectsDialog } from "../components/projects-common";
import { ConfirmDialog } from "../components/projects-dialogs";
import { askSecretary, findSecretary, openConnectorClient, openRequestOutput, QUICK_WAIT_MS, redirectUri, SecretaryUnreachable, startSignIn, clearSignInError, readSignInError, waitForRequest } from "../helpers/connector-sign-in";
import { notify } from "../helpers/notify";
import { openConnectorDetails, sealConnector } from "../helpers/project-content";

import "./connectors.css";

//-- the one-time rules on main per code host (connectors.setup.<kind>.<n>)
const RULES_STEPS: Partial<Record<ConnectorKind, number>> = { [ConnectorKind.GITHUB]: 4, [ConnectorKind.AZURE_DEVOPS]: 3 };

//-- Change a connector: its name, who may use it and its details.
function EditConnectorDialog({ connector, details, onClose, onDone }: { connector: ConnectorInfo; details: Record<string, string>; onClose: () => void; onDone: (connector: ConnectorInfo, details: Record<string, string>) => void }) {
    const entry = catalogEntry(connector.catalogId);
    const [name, setName] = useState(connector.name);
    const [fields, setFields] = useState<Record<string, string>>(() => (entry?.mail ? { ...details, password: "" } : details));
    const [access, setAccess] = useState<ConnectorAccessMap>({ [Role.SECRETARY]: connector.secretaryAccess, [Role.PROJECT_MANAGER]: connector.pmAccess, [Role.ENGINEER]: connector.engineerAccess });
    const [saving, setSaving] = useState(false);
    if (!entry) return null;

    //-- an inbox's password isn't shown again: left empty, the current one is kept
    const kept = entry.mail && !fields.password?.trim() ? { ...fields, password: details.password || "" } : fields;
    const checked = checkConnectorDetails(entry, kept);
    const ready = !!name.trim() && "details" in checked;

    const save = async () => {
        if (!ready || saving || !("details" in checked)) return;
        setSaving(true);
        try {
            const updated = await getAPI(ConnectorApi).update(connector.id, {
                name: name.trim(),
                secretaryAccess: access[Role.SECRETARY],
                pmAccess: access[Role.PROJECT_MANAGER],
                engineerAccess: access[Role.ENGINEER],
                details: await sealConnector(connector.ref, checked.details),
            });
            if (updated) onDone(updated, checked.details);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="ce-h" width={640} onClose={onClose}>
            <h2 id="ce-h" className="mono" style={{ margin: 0, fontSize: 20, fontWeight: 500 }}><Tlt id="connectors.edit.title" data={{ name: connector.name }} /></h2>
            <Fields busy={saving}>
                <div className="f">
                    <label className="lbl" htmlFor="cn-name"><Tlt id="connectors.add.name" /></label>
                    <input className="fin" id="cn-name" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} />
                </div>
                {entry.mail ? (
                    <ImapFields fields={fields} checked={checked} provider={mailProviderOfHost(fields.host || "")} editing onChange={setFields} />
                ) : (
                    <>
                        <ConnectorFields entry={entry} fields={fields} checked={checked} onChange={setFields} />
                        <span className="lbl"><Tlt id="connectors.add.step.who" /></span>
                        <AccessTable entry={entry} access={access} onChange={setAccess} />
                    </>
                )}
            </Fields>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="connectors.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!ready || saving} aria-busy={saving}><Tlt id="connectors.edit.save" /></button>
            </div>
        </ProjectsDialog>
    );
}

//-- how often the page reads the connector again while a code sign-in waits
const DEVICE_POLL_MS = 3_000;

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
    //-- the sign-in dialog, for a connector signed in with a token or a localhost sign-in
    const [choosing, setChoosing] = useState(false);
    //-- why the last sign-in didn't finish (here or on the callback page)
    const [signInError, setSignInError] = useState(() => readSignInError(id));
    //-- a code sign-in under way: the code to enter, and the token's end before it (a new token changes it)
    const [device, setDevice] = useState<DeviceSignInOutput & { before?: number }>();

    useEffect(() => clearSignInError(id), [id]);

    //-- while the code is valid: the connector read again until the secretary has saved the new sign-in
    useEffect(() => {
        if (!device) return;
        const timer = setInterval(async () => {
            if (Date.now() > device.expiresAt) {
                setDevice(undefined);
                setSignInError(getText(<Tlt id="connectors.signIn.codeExpired" />));
                return;
            }
            const found = (await getAPI(ConnectorApi).list())?.connectors.find((item) => item.id === id);
            if (found?.signInState === SignInState.SIGNED_IN && found.tokenExpiresAt !== device.before) {
                setConnector(found);
                setDevice(undefined);
                notify({ message: getText(<Tlt id="connectors.signIn.done" />), kind: "ok" });
            }
        }, DEVICE_POLL_MS);
        return () => clearInterval(timer);
    }, [device, id]);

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
        if (busy) return;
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

    //-- the client to sign in with: the one the secretary registered for this callback, or one it registers now
    const signInClient = async (keeper: TeamAgent, redirect: string = redirectUri()): Promise<ConnectorClient | string> => {
        if (client && (client.redirectUri ?? redirectUri()) === redirect) return client;
        const input: RegisterClientInput = { redirectUri: redirect };
        const created = await askSecretary(connector, keeper.id, ConnectorRequestKind.REGISTER, { input });
        if (!created) return "";
        const request = await waitForRequest(connector.id, created, QUICK_WAIT_MS);
        if (request.status === ConnectorRequestStatus.FAILED) return request.error || getText(<Tlt id="connectors.signIn.failed" />);
        if (request.status !== ConnectorRequestStatus.DONE) return getText(<Tlt id="connectors.signIn.offline" />);
        const output = await openRequestOutput(connector.ref, request, keeper.id).catch(() => undefined);
        const registered = output && typeof output === "object" && "clientId" in output && typeof output.clientId === "string" && "authorizeUrl" in output && typeof output.authorizeUrl === "string" ? { clientId: output.clientId, authorizeUrl: output.authorizeUrl, redirectUri: redirect } : undefined;
        if (registered) setClient(registered);
        return registered || getText(<Tlt id="connectors.signIn.failed" />);
    };

    //-- the device flow: the secretary asks the provider for a code; the tenant owner enters it on the provider's page
    const signInWithCode = async (keeper: TeamAgent) => {
        const created = await askSecretary(connector, keeper.id, ConnectorRequestKind.DEVICE);
        if (!created) return setSignInError(getText(<Tlt id="connectors.signIn.failed" />));
        const request = await waitForRequest(connector.id, created, QUICK_WAIT_MS);
        if (request.status === ConnectorRequestStatus.FAILED) return setSignInError(request.error || getText(<Tlt id="connectors.signIn.failed" />));
        if (request.status !== ConnectorRequestStatus.DONE) return setSignInError(getText(<Tlt id="connectors.signIn.offline" />));
        const output = await openRequestOutput(connector.ref, request, keeper.id).catch(() => undefined);
        const code =
            output && typeof output === "object" && "userCode" in output && typeof output.userCode === "string" && "verificationUri" in output && typeof output.verificationUri === "string" && /^https:\/\//.test(output.verificationUri) && "expiresAt" in output && typeof output.expiresAt === "number"
                ? { userCode: output.userCode, verificationUri: output.verificationUri, expiresAt: output.expiresAt }
                : undefined;
        if (!code) return setSignInError(getText(<Tlt id="connectors.signIn.failed" />));
        setDevice({ ...code, before: connector.tokenExpiresAt });
    };

    const signIn = async () => {
        if (!entry?.signIn || !secretary || signingIn) return;
        if (entry.signIn.token || entry.signIn.loopback) {
            setSignInError("");
            setChoosing(true);
            return;
        }
        setSigningIn(true);
        setSignInError("");
        setDevice(undefined);
        try {
            if (entry.signIn.flow === "device") return await signInWithCode(secretary);
            const using = await signInClient(secretary);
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
                            <button className="btn secondary" type="button" disabled={busy} aria-busy={busy} onClick={() => setStatus(ConnectorStatus.PAUSED)}>
                                <Tlt id="connectors.pause" />
                            </button>
                        ) : (
                            <button className="btn secondary" type="button" disabled={busy} aria-busy={busy} onClick={() => setStatus(ConnectorStatus.ACTIVE)}>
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
                            <button className={`btn ${connector.signInState === SignInState.SIGNED_IN ? "secondary" : "primary"}`} type="button" onClick={signIn} disabled={signingIn || !secretary} aria-busy={signingIn}>
                                <Tlt id={signingIn ? "connectors.signIn.starting" : device ? "connectors.signIn.newCode" : connector.signInState === SignInState.NOT_SIGNED_IN ? "connectors.signIn.button" : "connectors.signIn.again"} />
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
                    {connector.signInState === SignInState.SIGNED_IN && connector.signedInAt && entry.signIn.lapsesAfterDays && (
                        <span className="help" role="status">
                            <Tlt id="connectors.signIn.lapses" data={{ date: formatDate(connector.signedInAt + entry.signIn.lapsesAfterDays * 86_400_000) }} />
                        </span>
                    )}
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
                    {device && (
                        <div role="status" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            <span className="help">
                                <Tlt id="connectors.signIn.enterCode" />
                            </span>
                            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                                <code className="mono" data-testid="device-code" style={{ fontSize: 20, letterSpacing: "0.12em" }}>
                                    {device.userCode}
                                </code>
                                <button
                                    className="btn ghost sm"
                                    type="button"
                                    onClick={async () => {
                                        await window.navigator.clipboard.writeText(device.userCode);
                                        notify({ message: getText(<Tlt id="connectors.signIn.codeCopied" />), kind: "ok" });
                                    }}>
                                    <Tlt id="connectors.signIn.copy" />
                                </button>
                                <a className="btn primary sm" href={device.verificationUri} target="_blank" rel="noreferrer">
                                    <Tlt id="connectors.signIn.openPage" data={{ host: new URL(device.verificationUri).host }} />
                                </a>
                            </div>
                            <span className="meta">
                                <Tlt id="connectors.signIn.codeValid" data={{ time: new Date(device.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }} />
                            </span>
                        </div>
                    )}
                    {owner && entry.signIn.installUrl && (
                        <a className="help" href={entry.signIn.installUrl} target="_blank" rel="noreferrer">
                            <Tlt id="connectors.signIn.installMore" />
                        </a>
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
                    Object.entries(details)
                        //-- a password is never shown back
                        .filter(([key]) => entry?.fields.find((field) => field.key === key)?.kind !== "secret")
                        .map(([key, value]) => (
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
                {isGivenPerAgent(entry) ? (
                    <div className="kv">
                        <span className="meta">
                            <Tlt id="connectors.detail.access" />
                        </span>
                        <span>
                            <Tlt id="connectors.imap.access" />
                        </span>
                    </div>
                ) : (
                    <>
                        <div className="kv">
                            <span className="meta">
                                <Tlt id="connectors.detail.projects" />
                            </span>
                            <span>{used.map((project) => project.name).join(", ") || <Tlt id="connectors.detail.noProjects" />}</span>
                        </div>
                        <div className="kv">
                            <span className="meta">
                                <Tlt id="connectors.detail.access" />
                            </span>
                            <span className="access-row">
                                {(
                                    [
                                        [Role.SECRETARY, connector.secretaryAccess],
                                        [Role.PROJECT_MANAGER, connector.pmAccess],
                                        [Role.ENGINEER, connector.engineerAccess],
                                    ] as const
                                ).map(([role, level]) => (
                                    <AccessBadge key={role} role={role} level={level} />
                                ))}
                            </span>
                        </div>
                    </>
                )}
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
                        <Tlt id={isGivenPerAgent(entry) ? "connectors.imap.noAgents" : "connectors.detail.noAgents"} />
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

            {choosing && entry?.signIn && secretary && (
                <ConnectorSignInDialog
                    connector={connector}
                    entry={entry}
                    details={details || {}}
                    secretary={secretary}
                    clientFor={(redirect) => signInClient(secretary, redirect)}
                    onClose={() => setChoosing(false)}
                    onDone={(updated) => {
                        setConnector(updated);
                        setChoosing(false);
                        notify({ message: getText(<Tlt id="connectors.signIn.done" />), kind: "ok" });
                    }}
                />
            )}
            {editing && (
                <EditConnectorDialog
                    connector={connector}
                    details={details || {}}
                    onClose={() => setEditing(false)}
                    onDone={(updated, saved) => {
                        setConnector(updated);
                        setDetails(saved);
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
