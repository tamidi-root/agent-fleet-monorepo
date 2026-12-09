import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "ui";

import { CompanySettingsApi, ComputerStatus, formatAge, RealtimeEventType, type SettingsComputer } from "common";

import { useRealtime } from "../helpers/realtime";

import { release } from "./projects-common";
import { ConfirmDialog } from "./projects-dialogs";
import { AddComputerDialog } from "./settings-computer-dialog";

const HOT_PCT = 80;
const REFRESH_MS = 60_000;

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

//-- a capacity (8 cores, 16 GB) over its live usage
const Usage = ({ capacity, pct }: { capacity?: string; pct?: number }) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span className="mono" style={{ fontSize: 12 }}>{capacity || "—"}</span>
        <Meter pct={pct} />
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
    //-- the confirm modal open, if any
    const [confirming, setConfirming] = useState<{ computer: SettingsComputer; action: "cancel" | "remove" | "forget" }>();

    const reload = useCallback(async () => {
        const result = await getAPI(CompanySettingsApi).listComputers();
        result && setComputers(result.computers);
    }, []);

    //-- a computer registering, given, taken back or going on/offline arrives as a live event
    useRealtime([RealtimeEventType.COMPUTERS], () => void reload());
    //-- and once a minute for what changes without one (last seen, usage)
    useEffect(() => {
        const timer = setInterval(() => void reload(), REFRESH_MS);
        return () => clearInterval(timer);
    }, [reload]);

    //-- the same name can come back once a computer is removed: tell the old row apart
    const removedLabel = (computer: SettingsComputer) =>
        computer.status === ComputerStatus.REMOVED && computers.some((other) => other.id !== computer.id && other.name === computer.name);

    const act = async (computer: SettingsComputer, action: "cancel" | "remove" | "forget") => {
        setBusy(computer.id);
        try {
            const api = getAPI(CompanySettingsApi);
            const result =
                action === "cancel" ? await api.cancelComputer(computer.id) : action === "remove" ? await api.removeComputer(computer.id) : await api.forgetComputer(computer.id);
            result && setComputers(result.computers);
        } finally {
            setBusy(undefined);
            setConfirming(undefined);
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
                {!computers.length ? (
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: "40px 16px", border: "1px dashed var(--line-200)", borderRadius: 4, textAlign: "center" }}>
                        <Icon name="computers" size={64} strokeWidth={1.25} color="var(--ink-faint)" />
                        <p className="meta" style={{ margin: 0 }}><Tlt id="settings.computers.empty" /></p>
                    </div>
                ) : (
                    <div style={{ overflowX: "auto" }}>
                        <table className="cmp">
                            <thead>
                                <tr>
                                    {(["computer", "status", "assignment", "cpu", "ram", "disk"] as const).map((key) => (
                                        <th key={key} scope="col"><Tlt id={`settings.computers.${key}`} /></th>
                                    ))}
                                    <th scope="col"><span className="sr-only"><Tlt id="settings.computers.actions" /></span></th>
                                </tr>
                            </thead>
                            <tbody>
                                {computers.map((computer) => {
                                    const registered = computer.status === ComputerStatus.ONLINE || computer.status === ComputerStatus.OFFLINE;
                                    const online = computer.status === ComputerStatus.ONLINE;
                                    //-- the system on one line, fleet-host on the next; capacities are in the CPU / RAM / Disk columns
                                    const system = [computer.os, computer.arch].filter(Boolean).join(" · ");
                                    const diskPct = computer.diskTotalGb && computer.diskUsedGb !== undefined ? (computer.diskUsedGb / computer.diskTotalGb) * 100 : undefined;
                                    const inUse = !!computer.agentId;
                                    return (
                                        <tr key={computer.id}>
                                            <td style={{ whiteSpace: "normal", verticalAlign: "top", minWidth: 150, maxWidth: 240 }}>
                                                <div className="mono" style={{ fontSize: 13, fontWeight: 500, overflowWrap: "anywhere" }}>
                                                    {computer.name}
                                                    {removedLabel(computer) && <span className="meta"> <Tlt id="settings.computers.removedSuffix" /></span>}
                                                </div>
                                                {computer.status === ComputerStatus.INVITED ? (
                                                    <div className="meta"><Tlt id="settings.computers.waiting" data={{ time: expiresIn(computer.tokenExpiresAt) }} /></div>
                                                ) : computer.status === ComputerStatus.REMOVED ? (
                                                    <div className="meta"><Tlt id="settings.computers.cleaningUp" /></div>
                                                ) : (
                                                    <>
                                                        {system && <div className="meta">{system}</div>}
                                                        {computer.fleetHostVersion && <div className="meta" style={{ overflowWrap: "anywhere" }} title={computer.fleetHostVersion}>fleet-host {release(computer.fleetHostVersion)}</div>}
                                                    </>
                                                )}
                                                {registered && !computer.containerRuntime && <div className="meta" style={{ color: "var(--amber)" }}><Tlt id="settings.computers.notReady" /></div>}
                                            </td>
                                            <td style={{ verticalAlign: "top", whiteSpace: "normal" }}>
                                                <span className={`b ${BADGE[computer.status] || "idle"}`}><span className="d" /><Tlt id={`settings.computers.${computer.status}`} /></span>
                                                {computer.status !== ComputerStatus.INVITED && (
                                                    <div className="meta" style={{ marginTop: 6 }}><Tlt id="settings.computers.seen" data={{ when: seen(computer.lastSeenAt) }} /></div>
                                                )}
                                            </td>
                                            <td style={{ verticalAlign: "top", ...(inUse ? {} : { color: "var(--ink-faint)" }) }}>
                                                {inUse ? computer.agentName : registered ? <Tlt id="settings.computers.free" /> : "—"}
                                            </td>
                                            {registered ? (
                                                <>
                                                    <td style={{ verticalAlign: "top" }}>
                                                        <Usage
                                                            capacity={computer.cores ? getText(<Tlt id="settings.computers.cores" data={{ count: String(computer.cores) }} />) : undefined}
                                                            pct={online ? computer.cpuPct : undefined}
                                                        />
                                                    </td>
                                                    <td style={{ verticalAlign: "top" }}>
                                                        <Usage capacity={computer.memoryGb ? `${computer.memoryGb} GB` : undefined} pct={online ? computer.ramPct : undefined} />
                                                    </td>
                                                    <td style={{ verticalAlign: "top" }}>
                                                        <Usage capacity={computer.diskTotalGb ? `${computer.diskTotalGb} GB` : undefined} pct={online ? diskPct : undefined} />
                                                    </td>
                                                </>
                                            ) : (
                                                <td colSpan={3} className="meta" style={{ verticalAlign: "top" }}>—</td>
                                            )}
                                            <td style={{ verticalAlign: "top", textAlign: "right" }}>
                                                {computer.status === ComputerStatus.INVITED && (
                                                    <button className="btn ghost sm" type="button" disabled={busy === computer.id} onClick={() => setConfirming({ computer, action: "cancel" })}>
                                                        <Tlt id="settings.computers.cancel" />
                                                    </button>
                                                )}
                                                {registered && (
                                                    <button
                                                        className="btn danger sm"
                                                        type="button"
                                                        disabled={inUse || busy === computer.id}
                                                        title={inUse ? getText(<Tlt id="settings.computers.inUse" data={{ name: computer.agentName || "" }} />) : undefined}
                                                        onClick={() => setConfirming({ computer, action: "remove" })}>
                                                        <Tlt id="settings.computers.remove" />
                                                    </button>
                                                )}
                                                {computer.status === ComputerStatus.REMOVED && (
                                                    <button className="btn danger sm" type="button" disabled={busy === computer.id} onClick={() => setConfirming({ computer, action: "forget" })}>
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
            {confirming && (
                <ConfirmDialog
                    label={<Tlt id="settings.computers.confirmLabel" />}
                    title={<Tlt id={`settings.computers.${confirming.action}Title`} data={{ name: confirming.computer.name }} />}
                    body={<Tlt id={`settings.computers.${confirming.action}Body`} data={{ name: confirming.computer.name }} />}
                    confirm={<Tlt id={`settings.computers.${confirming.action}Button`} />}
                    onConfirm={() => act(confirming.computer, confirming.action)}
                    onClose={() => setConfirming(undefined)}
                />
            )}
        </div>
    );
}
