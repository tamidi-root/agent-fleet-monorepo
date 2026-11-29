import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useCallback, useEffect, useState } from "react";

import { CompanySettingsApi, ComputerStatus, formatAge, type SettingsComputer } from "common";

import { AddComputerDialog } from "./settings-computer-dialog";

const POLL_MS = 10_000;
const HOT_PCT = 80;

interface Props {
    computers: SettingsComputer[];
}

const BADGE: Record<string, string> = {
    [ComputerStatus.INVITED]: "wait",
    [ComputerStatus.ONLINE]: "okb",
    [ComputerStatus.OFFLINE]: "off",
    [ComputerStatus.REMOVED]: "idle",
};

const Meter = ({ pct }: { pct?: number }) =>
    pct === undefined ? (
        <span className="meta">—</span>
    ) : (
        <div className="mbar">
            <div className="bar"><i className={pct >= HOT_PCT ? "hot" : ""} style={{ width: `${Math.min(100, pct)}%` }} /></div>
            <span style={pct >= HOT_PCT ? { color: "var(--amber)" } : undefined}>{Math.round(pct)}%</span>
        </div>
    );

const seen = (timestamp?: number) => {
    if (!timestamp) return getText(<Tlt id="settings.computers.never" />);
    const age = formatAge(timestamp);
    return age === "now" ? getText(<Tlt id="settings.computers.now" />) : getText(<Tlt id="settings.computers.ago" data={{ age }} />);
};

//-- "23h" / "45m" until an invitation expires
const expiresIn = (timestamp?: number) => {
    const ms = Math.max(0, (timestamp || 0) - Date.now());
    const hours = Math.floor(ms / 3_600_000);
    return hours >= 1 ? `${hours}h` : `${Math.max(1, Math.ceil(ms / 60_000))}m`;
};

export function ComputersSection({ computers: initial }: Props) {
    const [computers, setComputers] = useState(initial);
    const [adding, setAdding] = useState(false);
    const [busy, setBusy] = useState<string>();

    const reload = useCallback(async () => {
        const result = await getAPI(CompanySettingsApi).listComputers();
        result && setComputers(result.computers);
    }, []);

    useEffect(() => {
        const timer = window.setInterval(reload, POLL_MS);
        return () => window.clearInterval(timer);
    }, [reload]);

    //-- the same name can come back once a computer is removed: tell the old row apart
    const removedLabel = (computer: SettingsComputer) =>
        computer.status === ComputerStatus.REMOVED && computers.some((other) => other.id !== computer.id && other.name === computer.name);

    const act = async (computer: SettingsComputer, action: "cancel" | "remove" | "forget") => {
        const confirmKey = { cancel: "settings.computers.cancelConfirm", remove: "settings.computers.removeConfirm", forget: "settings.computers.forgetConfirm" }[action];
        if (!window.confirm(getText(<Tlt id={confirmKey} data={{ name: computer.name }} />))) return;

        setBusy(computer.id);
        try {
            const api = getAPI(CompanySettingsApi);
            const result =
                action === "cancel" ? await api.cancelComputer(computer.id) : action === "remove" ? await api.removeComputer(computer.id) : await api.forgetComputer(computer.id);
            result && setComputers(result.computers);
        } finally {
            setBusy(undefined);
        }
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <section className="panel" aria-labelledby="cl-h">
                <div className="ph">
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <h2 id="cl-h" className="lbl" style={{ margin: 0 }}><Tlt id="settings.computers.list" data={{ count: String(computers.length) }} /></h2>
                        <span className="meta"><Tlt id="settings.computers.updates" /></span>
                    </div>
                    <button className="btn primary sm" type="button" onClick={() => setAdding(true)}><Tlt id="settings.computers.addButton" /></button>
                </div>
                <p className="help"><Tlt id="settings.computers.help" /></p>
                {!computers.length ? (
                    <p className="meta" style={{ margin: 0 }}><Tlt id="settings.computers.empty" /></p>
                ) : (
                    <div style={{ overflowX: "auto" }}>
                        <table style={{ minWidth: 860 }}>
                            <thead>
                                <tr>
                                    {(["computer", "agent", "cpu", "ram", "disk", "lastSeen", "status", "actions"] as const).map((key) => (
                                        <th key={key} scope="col"><Tlt id={`settings.computers.${key}`} /></th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {computers.map((computer) => {
                                    const registered = computer.status === ComputerStatus.ONLINE || computer.status === ComputerStatus.OFFLINE;
                                    const online = computer.status === ComputerStatus.ONLINE;
                                    const spec = [
                                        computer.os,
                                        computer.arch,
                                        computer.cores && getText(<Tlt id="settings.computers.cores" data={{ count: String(computer.cores) }} />),
                                        computer.memoryGb && `${computer.memoryGb} GB`,
                                        computer.fleetHostVersion && `fleet-host ${computer.fleetHostVersion}`,
                                    ].filter(Boolean);
                                    const inUse = !!computer.agentId;
                                    return (
                                        <tr key={computer.id}>
                                            <td>
                                                <div className="mono" style={{ fontSize: 13, fontWeight: 500 }}>
                                                    {computer.name}
                                                    {removedLabel(computer) && <span className="meta"> <Tlt id="settings.computers.removedSuffix" /></span>}
                                                </div>
                                                {computer.status === ComputerStatus.INVITED ? (
                                                    <div className="meta"><Tlt id="settings.computers.waiting" data={{ time: expiresIn(computer.tokenExpiresAt) }} /></div>
                                                ) : computer.status === ComputerStatus.REMOVED ? (
                                                    <div className="meta"><Tlt id="settings.computers.cleaningUp" /></div>
                                                ) : (
                                                    spec.length > 0 && <div className="meta">{spec.join(" · ")}</div>
                                                )}
                                                {registered && !computer.containerRuntime && <div className="meta" style={{ color: "var(--amber)" }}><Tlt id="settings.computers.notReady" /></div>}
                                            </td>
                                            <td style={inUse ? undefined : { color: "var(--ink-faint)" }}>
                                                {inUse ? computer.agentName : registered ? <Tlt id="settings.computers.free" /> : "—"}
                                            </td>
                                            <td><Meter pct={online ? computer.cpuPct : undefined} /></td>
                                            <td><Meter pct={online ? computer.ramPct : undefined} /></td>
                                            <td className="mono" style={{ fontSize: 12 }}>
                                                {registered && computer.diskTotalGb ? `${computer.diskUsedGb ?? 0} / ${computer.diskTotalGb} GB` : "—"}
                                            </td>
                                            <td className="meta">{computer.status === ComputerStatus.INVITED ? "—" : seen(computer.lastSeenAt)}</td>
                                            <td>
                                                <span className={`b ${BADGE[computer.status] || "idle"}`}><span className="d" /><Tlt id={`settings.computers.${computer.status}`} /></span>
                                            </td>
                                            <td>
                                                {computer.status === ComputerStatus.INVITED && (
                                                    <button className="btn ghost sm" type="button" disabled={busy === computer.id} onClick={() => act(computer, "cancel")}>
                                                        <Tlt id="settings.computers.cancel" />
                                                    </button>
                                                )}
                                                {registered && (
                                                    <button
                                                        className="btn danger sm"
                                                        type="button"
                                                        disabled={inUse || busy === computer.id}
                                                        title={inUse ? getText(<Tlt id="settings.computers.inUse" data={{ name: computer.agentName || "" }} />) : undefined}
                                                        onClick={() => act(computer, "remove")}>
                                                        <Tlt id="settings.computers.remove" />
                                                    </button>
                                                )}
                                                {computer.status === ComputerStatus.REMOVED && (
                                                    <button className="btn ghost sm" type="button" disabled={busy === computer.id} onClick={() => act(computer, "forget")}>
                                                        <Tlt id="settings.computers.forget" />
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
                {computers.some((computer) => computer.agentId) && (
                    <p className="meta" style={{ margin: 0 }}><Tlt id="settings.computers.inUseNote" /></p>
                )}
            </section>

            {adding && <AddComputerDialog onClose={() => setAdding(false)} onAdded={reload} />}
        </div>
    );
}
