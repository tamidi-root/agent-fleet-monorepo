import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import {
    CompanySettingsApi,
    formatBytes,
    formatCents,
    formatDate,
    MEMORY_FREE_BYTES,
    MEMORY_RETENTION_DAYS,
    MemoryMoveStatus,
    MemoryProvider,
    MemoryStatus,
    type MemoryTestResponse,
    percentOf,
    type SettingsAi,
    type SettingsMemory,
} from "common";

import { notify } from "../helpers/notify";
import { AwsSetup, CONNECT_POLL_MS, regionLabel, TestResults } from "./settings-memory-aws";
import { EmbeddingPanel } from "./settings-memory-embedding";
import { MoveDialog, MoveStatus } from "./settings-memory-move";

const STATUS_BADGE: Record<MemoryStatus, string> = {
    [MemoryStatus.NOT_SET]: "act",
    [MemoryStatus.ACTIVE]: "okb",
    [MemoryStatus.NOT_CHECKED]: "act",
    [MemoryStatus.DISCONNECTED]: "off",
};

function Heading({ id, title, help, status, action }: { id: string; title: string; help: string; status?: MemoryStatus; action?: ReactNode }) {
    return (
        <div className="ph">
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <h2 id={id} className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id={title} /></h2>
                <p className="help"><Tlt id={help} /></p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                {status && <span className={`b ${STATUS_BADGE[status]}`}><span className="d" /><Tlt id={`settings.memory.status.${status}`} /></span>}
                {action}
            </div>
        </div>
    );
}

//-- Platform storage (preselected) or the tenant's own AWS S3
function StorageChoice({ memory, onChange }: { memory: SettingsMemory; onChange: (memory: SettingsMemory) => void }) {
    const [choice, setChoice] = useState<MemoryProvider.PLATFORM | MemoryProvider.AWS>(MemoryProvider.PLATFORM);
    const [saving, setSaving] = useState(false);

    const usePlatform = async () => {
        setSaving(true);
        try {
            const saved = await getAPI(CompanySettingsApi).saveMemory({ provider: MemoryProvider.PLATFORM });
            if (saved) {
                notify({ message: getText(<Tlt id="settings.memory.saved" data={{ name: getText(<Tlt id="settings.memory.provider.PLATFORM" />) }} />), kind: "ok" });
                onChange(saved);
            }
        } finally {
            setSaving(false);
        }
    };

    const options = [
        { id: MemoryProvider.PLATFORM, lines: ["settings.memory.platform.line1", "settings.memory.platform.line2", "settings.memory.platform.line3"] },
        { id: MemoryProvider.AWS, lines: ["settings.memory.own.line1", "settings.memory.own.line2", "settings.memory.own.line3"] },
    ] as const;

    return (
        <>
            <div role="radiogroup" aria-label={getText(<Tlt id="settings.memory.choice" />)} className="grid2">
                {options.map((option) => (
                    <button key={option.id} type="button" role="radio" aria-checked={choice === option.id} className="opt" onClick={() => setChoice(option.id)}>
                        <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <span className="t"><Tlt id={`settings.memory.provider.${option.id}`} /></span>
                            {option.id === MemoryProvider.PLATFORM && <span className="b okb" style={{ padding: "1px 6px" }}><Tlt id="settings.memory.platform.recommended" /></span>}
                        </span>
                        {option.lines.map((line) => (
                            <span key={line} className="meta" style={{ whiteSpace: "normal" }}>
                                <Tlt id={line} data={{ region: regionLabel(memory.platformRegion) }} />
                            </span>
                        ))}
                    </button>
                ))}
            </div>
            {choice === MemoryProvider.PLATFORM ? (
                <>
                    <p className="help"><Tlt id="settings.memory.platform.retention" data={{ days: String(MEMORY_RETENTION_DAYS) }} /></p>
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <button className="btn primary sm" type="button" disabled={saving} onClick={usePlatform}><Tlt id="settings.memory.platform.use" /></button>
                    </div>
                </>
            ) : (
                <AwsSetup memory={memory} onChange={onChange} />
            )}
        </>
    );
}

function StoragePanel({ memory, onChange }: { memory: SettingsMemory; onChange: (memory: SettingsMemory) => void }) {
    const [again, setAgain] = useState(false);
    const [switching, setSwitching] = useState(false);
    const [result, setResult] = useState<MemoryTestResponse>();
    const [testing, setTesting] = useState(false);
    const settable = memory.status !== MemoryStatus.ACTIVE;
    const copying = memory.move?.status === MemoryMoveStatus.COPYING;
    const switchOpen = !!memory.move && [MemoryMoveStatus.WAITING_FOR_AWS, MemoryMoveStatus.COPYING, MemoryMoveStatus.FAILED].includes(memory.move.status);
    const latest = useRef(onChange);
    latest.current = onChange;

    //-- the copy runs on the server: follow it until it finishes
    useEffect(() => {
        if (!copying) return;
        const timer = setInterval(async () => {
            const next = await getAPI(CompanySettingsApi).getMemory();
            next && latest.current(next);
        }, CONNECT_POLL_MS);
        return () => clearInterval(timer);
    }, [copying]);

    const changed = (next: SettingsMemory) => {
        setAgain(false);
        setResult(undefined);
        onChange(next);
    };

    if (memory.status === MemoryStatus.NOT_SET || (settable && again)) {
        return (
            <section className="panel" aria-labelledby="mem-h">
                <Heading id="mem-h" title="settings.memory.title" help="settings.memory.help" status={memory.status} />
                <StorageChoice memory={memory} onChange={changed} />
                {again && (
                    <div>
                        <button className="btn ghost sm" type="button" onClick={() => setAgain(false)}><Tlt id="settings.memory.cancel" /></button>
                    </div>
                )}
            </section>
        );
    }

    const test = async () => {
        setTesting(true);
        try {
            const response = await getAPI(CompanySettingsApi).testMemory();
            if (response) {
                setResult(response);
                //-- a passing test refreshes "last checked"
                const next = response.ok && (await getAPI(CompanySettingsApi).getMemory());
                next && onChange(next);
            }
        } finally {
            setTesting(false);
        }
    };

    const provider = memory.provider ?? MemoryProvider.PLATFORM;
    const platform = provider === MemoryProvider.PLATFORM;
    const rows = [
        { key: "storage", value: getText(<Tlt id={`settings.memory.provider.${provider}`} />) },
        { key: "region", value: memory.location && regionLabel(memory.location) },
        { key: "bucket", value: memory.bucket, mono: true },
        { key: "role", value: memory.principal, mono: true },
        { key: "kms", value: memory.extra, mono: true },
        { key: "checked", value: memory.verifiedAt ? formatDate(memory.verifiedAt) : getText(<Tlt id="settings.memory.never" />) },
    ].filter((row) => row.value);

    return (
        <section className="panel" aria-labelledby="mema-h">
            <Heading
                id="mema-h"
                title="settings.memory.title"
                help="settings.memory.help"
                status={memory.status}
                action={
                    memory.status === MemoryStatus.ACTIVE &&
                    (!switchOpen || memory.move?.status === MemoryMoveStatus.WAITING_FOR_AWS) && (
                        <button className="btn secondary sm" type="button" aria-haspopup="dialog" onClick={() => setSwitching(true)}><Tlt id="settings.memory.move.switch" /></button>
                    )
                }
            />
            {memory.move && <MoveStatus memory={memory} onChange={onChange} />}
            {memory.status === MemoryStatus.DISCONNECTED && <p className="help" style={{ color: "var(--danger)" }}><Tlt id="settings.memory.disconnectedHelp" /></p>}
            {memory.status === MemoryStatus.NOT_CHECKED && <p className="help" style={{ color: "var(--amber)" }}><Tlt id="settings.memory.notCheckedHelp" /></p>}
            <div>
                {rows.map((row) => (
                    <div key={row.key} className="kv">
                        <span><Tlt id={`settings.memory.kv.${row.key}`} /></span>
                        <span className={row.mono ? "mono" : undefined} style={{ fontSize: row.mono ? 12 : undefined, overflowWrap: "anywhere", textAlign: "right" }}>{row.value}</span>
                    </div>
                ))}
            </div>
            {platform && memory.usage && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                        <span className="cap"><Tlt id="settings.memory.usage" data={{ used: formatBytes(memory.usage.bytes), free: formatBytes(MEMORY_FREE_BYTES) }} /></span>
                        <span className="cap"><Tlt id="settings.memory.month" data={{ amount: formatCents(memory.usage.monthCents) }} /></span>
                    </div>
                    <div className="bar"><i style={{ width: `${percentOf(memory.usage.bytes, MEMORY_FREE_BYTES)}%` }} /></div>
                    <p className="help"><Tlt id="settings.memory.platform.pricing" /> <Tlt id="settings.memory.platform.retention" data={{ days: String(MEMORY_RETENTION_DAYS) }} /></p>
                </div>
            )}
            {result && <TestResults result={result} />}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="btn secondary sm" type="button" disabled={testing} onClick={test}><Tlt id="settings.memory.test" /></button>
                {settable && <button className="btn primary sm" type="button" onClick={() => setAgain(true)}><Tlt id="settings.memory.setupAgain" /></button>}
            </div>
            {switching && (
                <MoveDialog
                    memory={memory}
                    onClose={() => setSwitching(false)}
                    onStarted={(next) => {
                        setSwitching(false);
                        onChange(next);
                    }}
                />
            )}
        </section>
    );
}

function AgentMemoryPanel({ memory }: { memory: SettingsMemory }) {
    return (
        <section className="panel" aria-labelledby="mag-h">
            <Heading id="mag-h" title="settings.memory.agents.title" help="settings.memory.agents.help" />
            {!memory.agents.length ? (
                <p className="help"><Tlt id="settings.memory.agents.none" /></p>
            ) : (
                <div style={{ overflowX: "auto" }}>
                    <table>
                        <thead>
                            <tr>
                                {["agent", "version", "entries", "size", "lastSync"].map((column) => <th key={column} scope="col"><Tlt id={`settings.memory.agents.${column}`} /></th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {memory.agents.map((agent) => (
                                <tr key={agent.agentId}>
                                    <td>{agent.name}</td>
                                    <td className="mono">{agent.version !== undefined ? `v${agent.version}` : "—"}</td>
                                    <td className="mono">{agent.nodes ?? "—"}</td>
                                    <td className="mono">{agent.bytes !== undefined ? formatBytes(agent.bytes) : "—"}</td>
                                    <td>{agent.syncedAt ? formatDate(agent.syncedAt) : <span className="n"><Tlt id="settings.memory.agents.notSynced" /></span>}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

interface Props {
    memory: SettingsMemory;
    ai: SettingsAi;
    onChange: (memory: SettingsMemory) => void;
}

export function MemorySection({ memory, ai, onChange }: Props) {
    return (
        <>
            <StoragePanel memory={memory} onChange={onChange} />
            <EmbeddingPanel memory={memory} ai={ai} onChange={onChange} />
            <AgentMemoryPanel memory={memory} />
        </>
    );
}
