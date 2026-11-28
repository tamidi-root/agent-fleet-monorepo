import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";

import { CompanySettingsApi, ComputerStatus, formatAge, type SettingsComputer } from "common";

import { notify } from "../helpers/notify";

const POLL_MS = 10_000;
const HOT_PCT = 80;
const INSTALL_URL = "https://get.agentfleet.dev";

interface Props {
    tokenLast4: string;
    //-- the full token, only while it is fresh in this page
    token?: string;
    rotated: boolean;
    computers: SettingsComputer[];
    onRotate: () => Promise<void>;
}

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

export function ComputersSection({ tokenLast4, token, rotated, computers: initial, onRotate }: Props) {
    const [computers, setComputers] = useState(initial);
    const [show, setShow] = useState(false);
    const [rotating, setRotating] = useState(false);

    useEffect(() => {
        const timer = window.setInterval(async () => {
            const result = await getAPI(CompanySettingsApi).listComputers();
            result && setComputers(result.computers);
        }, POLL_MS);
        return () => window.clearInterval(timer);
    }, []);

    const masked = `flreg_${"•".repeat(12)}${tokenLast4}`;
    const shown = show && token ? token : masked;

    const copy = async () => {
        if (!token) return;
        await navigator.clipboard.writeText(token);
        notify({ message: getText(<Tlt id="settings.computers.copied" />), kind: "ok" });
    };

    const rotate = async () => {
        setRotating(true);
        try {
            await onRotate();
            setShow(true);
        } finally {
            setRotating(false);
        }
    };

    const note = rotated ? "settings.computers.noteRotated" : token ? "settings.computers.noteFresh" : "settings.computers.note";

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <section className="panel" aria-labelledby="tk-h">
                <div className="ph">
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <h2 id="tk-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="settings.computers.title" /></h2>
                        <p className="help"><Tlt id="settings.computers.help" /></p>
                    </div>
                </div>
                <pre className="code">
                    <span style={{ color: "var(--signal-text)" }}>$</span> curl -fsSL {INSTALL_URL} | sh{"\n"}
                    <span style={{ color: "var(--signal-text)" }}>$</span> fleet-host register --token {shown}
                </pre>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <span className="lbl"><Tlt id="settings.computers.token" /></span>
                    <div className="tok">
                        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{shown}</span>
                        <button className="btn ghost sm" type="button" disabled={!token} onClick={() => setShow(!show)} aria-pressed={show && !!token}>
                            <Tlt id={show && token ? "settings.computers.hide" : "settings.computers.show"} />
                        </button>
                        <button className="btn ghost sm" type="button" disabled={!token} onClick={copy}><Tlt id="settings.computers.copy" /></button>
                        <button className="btn secondary sm" type="button" disabled={rotating} onClick={rotate}><Tlt id="settings.computers.rotate" /></button>
                    </div>
                    <span className="meta"><Tlt id={note} /></span>
                </div>
            </section>

            <section className="panel" aria-labelledby="cl-h">
                <div className="ph">
                    <h2 id="cl-h" className="lbl" style={{ margin: 0 }}><Tlt id="settings.computers.list" data={{ count: String(computers.length) }} /></h2>
                    <span className="meta"><Tlt id="settings.computers.updates" /></span>
                </div>
                {!computers.length ? (
                    <p className="meta" style={{ margin: 0 }}><Tlt id="settings.computers.empty" /></p>
                ) : (
                    <div style={{ overflowX: "auto" }}>
                        <table style={{ minWidth: 820 }}>
                            <thead>
                                <tr>
                                    {(["computer", "agents", "cpu", "ram", "disk", "lastSeen", "status"] as const).map((key) => (
                                        <th key={key} scope="col"><Tlt id={`settings.computers.${key}`} /></th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {computers.map((computer) => {
                                    const online = computer.status === ComputerStatus.ONLINE;
                                    const spec = [computer.os, computer.arch, computer.cores && getText(<Tlt id="settings.computers.cores" data={{ count: String(computer.cores) }} />)].filter(Boolean);
                                    return (
                                        <tr key={computer.id}>
                                            <td>
                                                <div className="mono" style={{ fontSize: 13, fontWeight: 500 }}>{computer.name}</div>
                                                {spec.length > 0 && <div className="meta">{spec.join(" · ")}</div>}
                                            </td>
                                            <td style={computer.agents.length ? undefined : { color: "var(--ink-faint)" }}>
                                                {computer.agents.length ? computer.agents.join(", ") : <Tlt id="settings.computers.none" />}
                                            </td>
                                            <td><Meter pct={online ? computer.cpuPct : undefined} /></td>
                                            <td><Meter pct={online ? computer.ramPct : undefined} /></td>
                                            <td className="mono" style={{ fontSize: 12 }}>
                                                {computer.diskTotalGb ? `${computer.diskUsedGb ?? 0} / ${computer.diskTotalGb} GB` : "—"}
                                            </td>
                                            <td className="meta">{seen(computer.lastSeenAt)}</td>
                                            <td>
                                                <span className={`b ${online ? "okb" : "off"}`}><span className="d" /><Tlt id={`settings.computers.${computer.status}`} /></span>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </div>
    );
}
