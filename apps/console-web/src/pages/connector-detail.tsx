import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import {
    type ConnectionInfo,
    ConnectorApi,
    type ConnectorInfo,
    ConnectorKind,
    ConnectorScope,
    ConnectorStatus,
    formatDate,
    ProjectApi,
} from "common";

import { useIsOwner } from "../components/console-shell";
import { Loading } from "../components/loading";
import { ConfirmDialog } from "../components/projects-dialogs";
import { SlackAppTemplate, SlackAppTokenDialog } from "../components/slack-app-template";
import { notify } from "../helpers/notify";
import { openConnectorDetails } from "../helpers/project-content";

import "./connectors.css";

//-- One connector: its sealed details (opened here), who may use it, the projects using it, and each agent's
//-- connection as its runtime reports it (never a credential).
export default function ConnectorDetailPage() {
    const navigator = useNavigator();
    const id = String(navigator.getParams().id || "");
    const owner = useIsOwner();
    const [connector, setConnector] = useState<ConnectorInfo | null>();
    const [details, setDetails] = useState<Record<string, string>>();
    const [connections, setConnections] = useState<ConnectionInfo[]>([]);
    const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
    const [removing, setRemoving] = useState(false);
    const [template, setTemplate] = useState(false);
    const [tokenOpen, setTokenOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        void (async () => {
            const [list, links, all] = await Promise.all([
                getAPI(ConnectorApi).list(),
                getAPI(ConnectorApi)
                    .connections(id)
                    .catch(() => undefined),
                getAPI(ProjectApi).listProjects(),
            ]);
            const found = list?.connectors.find((item) => item.id === id);
            setConnector(found || null);
            setConnections(links?.connections || []);
            setProjects((all?.projects || []).map((project) => ({ id: project.id, name: project.name })));
            if (found) setDetails(await openConnectorDetails(found.ref, found.details));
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

    return (
        <div className="pg-connectors af-page" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <div
                style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-end",
                    gap: 16,
                    flexWrap: "wrap",
                }}
            >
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
                        <span
                            className={`b ${connector.status === ConnectorStatus.ACTIVE ? "okb" : "off"}`}
                            style={{ fontSize: 12, verticalAlign: "middle" }}
                        >
                            <span className="d" />
                            <Tlt id={`connectors.status.${connector.status}`} />
                        </span>
                    </h1>
                    <span className="meta">
                        <Tlt id={`connectors.kind.${connector.kind}`} /> ·{" "}
                        <Tlt id={`connectors.auth.${connector.auth}`} />
                    </span>
                </div>
                {owner && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {connector.kind === ConnectorKind.SLACK && (
                            <button className="btn secondary" type="button" onClick={() => setTemplate(true)}>
                                <Tlt id="connectors.slackApp.show" />
                            </button>
                        )}
                        {connector.kind === ConnectorKind.SLACK && (
                            <button className="btn secondary" type="button" onClick={() => setTokenOpen(true)}>
                                <Tlt id={connector.hasSecret ? "connectors.slackToken.replace" : "connectors.slackToken.add"} />
                            </button>
                        )}
                        {connector.status === ConnectorStatus.ACTIVE ? (
                            <button
                                className="btn secondary"
                                type="button"
                                disabled={busy}
                                onClick={() => setStatus(ConnectorStatus.PAUSED)}
                            >
                                <Tlt id="connectors.pause" />
                            </button>
                        ) : (
                            <button
                                className="btn secondary"
                                type="button"
                                disabled={busy}
                                onClick={() => setStatus(ConnectorStatus.ACTIVE)}
                            >
                                <Tlt id="connectors.resume" />
                            </button>
                        )}
                        <button className="btn danger" type="button" onClick={() => setRemoving(true)}>
                            <Tlt id="connectors.remove" />
                        </button>
                    </div>
                )}
            </div>

            <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <h2 className="lbl" style={{ margin: 0 }}>
                    <Tlt id="connectors.detail.details" />
                </h2>
                {!connector.details && (
                    <span className="help">
                        <Tlt id="connectors.detail.incomplete" />
                    </span>
                )}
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
                            <span className="mono" style={{ fontSize: 13 }}>
                                {value}
                            </span>
                        </div>
                    ))}
                <div className="kv">
                    <span className="meta">
                        <Tlt id="connectors.detail.where" />
                    </span>
                    <span>
                        {connector.scope === ConnectorScope.COMPANY ? (
                            <Tlt id="connectors.scope.COMPANY" />
                        ) : (
                            used.map((project) => project.name).join(", ") || <Tlt id="connectors.detail.noProjects" />
                        )}
                    </span>
                </div>
                <div className="kv">
                    <span className="meta">
                        <Tlt id="connectors.detail.access" />
                    </span>
                    <span>
                        <Tlt id="team.role.SECRETARY" />: <Tlt id={`connectors.access.${connector.secretaryAccess}`} />{" "}
                        · <Tlt id="team.role.PROJECT_MANAGER" />: <Tlt id={`connectors.access.${connector.pmAccess}`} />{" "}
                        · <Tlt id="team.role.ENGINEER" />: <Tlt id={`connectors.access.${connector.engineerAccess}`} />
                    </span>
                </div>
                {connector.kind === ConnectorKind.SLACK && (
                    <div className="kv">
                        <span className="meta">
                            <Tlt id="connectors.slackToken.realtime" />
                        </span>
                        <span>
                            <Tlt id={connector.hasSecret ? "connectors.slackToken.on" : "connectors.slackToken.off"} />
                        </span>
                    </div>
                )}
            </section>

            <section className="panel" style={{ padding: 0, gap: 0, overflowX: "auto" }} aria-labelledby="cn-conn">
                <h2 id="cn-conn" className="lbl" style={{ margin: 0, padding: "16px 20px" }}>
                    <Tlt
                        id="connectors.detail.connections"
                        data={{ connected: String(connector.connected), allowed: String(connector.allowed) }}
                    />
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
                                        <span
                                            className={`b ${
                                                connection.status === "CONNECTED"
                                                    ? "okb"
                                                    : connection.status === "FAILED" || connection.status === "REVOKED"
                                                    ? "off"
                                                    : "idle"
                                            }`}
                                        >
                                            <span className="d" />
                                            <Tlt id={`connectors.connection.${connection.status || "NONE"}`} />
                                        </span>
                                    </td>
                                    <td className="meta">
                                        {connection.lastUsedAt ? (
                                            <Tlt
                                                id="connectors.detail.lastUsed"
                                                data={{ date: formatDate(connection.lastUsedAt) }}
                                            />
                                        ) : connection.connectedAt ? (
                                            <Tlt
                                                id="connectors.detail.since"
                                                data={{ date: formatDate(connection.connectedAt) }}
                                            />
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

            {template && <SlackAppTemplate name={connector.name} onClose={() => setTemplate(false)} />}
            {tokenOpen && (
                <SlackAppTokenDialog
                    connector={connector}
                    onClose={() => setTokenOpen(false)}
                    onDone={(updated) => {
                        setConnector(updated);
                        setTokenOpen(false);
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
