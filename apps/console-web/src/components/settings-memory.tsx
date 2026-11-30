import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useRef, useState } from "react";

import {
    AWS_REGIONS,
    type AwsPoliciesResponse,
    CompanySettingsApi,
    formatBytes,
    formatCents,
    formatDate,
    MEMORY_FREE_BYTES,
    MEMORY_RETENTION_DAYS,
    MemoryProvider,
    MemoryStatus,
    type MemoryTestResponse,
    percentOf,
    type SettingsAi,
    type SettingsMemory,
} from "common";

import { notify } from "../helpers/notify";
import { EmbeddingPanel } from "./settings-memory-embedding";

const STATUS_BADGE: Record<MemoryStatus, string> = {
    [MemoryStatus.NOT_SET]: "act",
    [MemoryStatus.ACTIVE]: "okb",
    [MemoryStatus.NOT_CHECKED]: "act",
    [MemoryStatus.DISCONNECTED]: "off",
};

const CONNECT_POLL_MS = 5000;

const regionLabel = (region: string) => (region === "ap-southeast-1" ? getText(<Tlt id="settings.memory.singapore" data={{ region }} />) : region);

const copy = async (text: string, message: string) => {
    await navigator.clipboard.writeText(text);
    notify({ message, kind: "ok" });
};

function Heading({ id, title, help, status }: { id: string; title: string; help: string; status?: MemoryStatus }) {
    return (
        <div className="ph">
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <h2 id={id} className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id={title} /></h2>
                <p className="help"><Tlt id={help} /></p>
            </div>
            {status && <span className={`b ${STATUS_BADGE[status]}`}><span className="d" /><Tlt id={`settings.memory.status.${status}`} /></span>}
        </div>
    );
}

function TestResults({ result }: { result: MemoryTestResponse }) {
    if (result.skipped) {
        return <p className="help" role="status"><Tlt id="settings.memory.testSkipped" /></p>;
    }

    return (
        <div role="status" style={{ display: "flex", flexDirection: "column", gap: 6, padding: "12px 14px", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}>
            <span className="lbl" style={{ color: result.ok ? "var(--signal-text)" : "var(--danger)" }}><Tlt id={result.ok ? "settings.memory.testPassed" : "settings.memory.testFailed"} /></span>
            {result.checks.map((check) => (
                <div key={check.id} style={{ display: "flex", gap: 10, fontSize: 13, lineHeight: "20px" }}>
                    <span className="mono" aria-hidden="true" style={{ color: check.ok ? "var(--signal-text)" : "var(--danger)" }}>{check.ok ? "✓" : "✗"}</span>
                    <span>
                        <Tlt id={`settings.memory.check.${check.id}`} />
                        {check.detail && <span className="meta" style={{ display: "block", whiteSpace: "normal" }}>{check.detail}</span>}
                    </span>
                </div>
            ))}
        </div>
    );
}

//-- the tenant's AWS storage: the quick-create link (default) or the role set up by hand
function AwsSetup({ memory, onChange }: { memory: SettingsMemory; onChange: (memory: SettingsMemory) => void }) {
    const [region, setRegion] = useState<string>("ap-southeast-1");
    const [createBucket, setCreateBucket] = useState(true);
    const [bucket, setBucket] = useState(() => `agent-memory-${Math.random().toString(36).slice(2, 10)}`);
    const [kmsKey, setKmsKey] = useState("");
    const [manual, setManual] = useState(!memory.connectAvailable);
    const [link, setLink] = useState<string>();
    const [policies, setPolicies] = useState<AwsPoliciesResponse>();
    const [roleArn, setRoleArn] = useState("");
    const [result, setResult] = useState<MemoryTestResponse>();
    const [busy, setBusy] = useState(false);
    const changed = useRef(onChange);
    changed.current = onChange;

    //-- while AWS creates the stack: the stack reports back and the storage turns active
    useEffect(() => {
        if (!link) return;
        const timer = setInterval(async () => {
            const next = await getAPI(CompanySettingsApi).getMemory();
            if (next?.status === MemoryStatus.ACTIVE) {
                notify({ message: getText(<Tlt id="settings.memory.connected" data={{ bucket: next.bucket || "" }} />), kind: "ok" });
                setLink(undefined);
                changed.current(next);
            }
        }, CONNECT_POLL_MS);
        return () => clearInterval(timer);
    }, [link]);

    const run = async (action: () => Promise<void>) => {
        setBusy(true);
        try {
            await action();
        } finally {
            setBusy(false);
        }
    };

    const connect = () =>
        run(async () => {
            const response = await getAPI(CompanySettingsApi).connectAws({ location: region, bucket: bucket.trim(), createBucket, extra: kmsKey.trim() || undefined });
            if (response) {
                setLink(response.url);
                window.open(response.url, "_blank", "noopener");
            }
        });

    const showPolicies = () =>
        run(async () => {
            const response = await getAPI(CompanySettingsApi).awsPolicies({ bucket: bucket.trim(), extra: kmsKey.trim() || undefined });
            response && setPolicies(response);
        });

    const storage = () => ({ provider: MemoryProvider.AWS, bucket: bucket.trim(), location: region, principal: roleArn.trim(), extra: kmsKey.trim() || undefined });

    const test = () =>
        run(async () => {
            const response = await getAPI(CompanySettingsApi).testMemory({ storage: storage() });
            response && setResult(response);
        });

    const save = () =>
        run(async () => {
            const saved = await getAPI(CompanySettingsApi).saveMemory(storage());
            if (saved) {
                notify({ message: getText(<Tlt id="settings.memory.saved" data={{ name: getText(<Tlt id="settings.memory.provider.AWS" />) }} />), kind: "ok" });
                onChange(saved);
            }
        });

    if (link) {
        return (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "14px 16px", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}>
                <span className="lbl" role="status"><Tlt id="settings.memory.waiting.title" /></span>
                <p className="help"><Tlt id="settings.memory.waiting.help" /></p>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <a className="btn secondary sm" href={link} target="_blank" rel="noopener noreferrer"><Tlt id="settings.memory.waiting.open" /></a>
                    <button className="btn secondary sm" type="button" onClick={() => copy(link, getText(<Tlt id="settings.memory.waiting.copied" />))}><Tlt id="settings.memory.waiting.copy" /></button>
                    <button className="btn ghost sm" type="button" onClick={() => setLink(undefined)}><Tlt id="settings.memory.cancel" /></button>
                </div>
            </div>
        );
    }

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="grid2">
                <div className="f">
                    <label className="lbl" htmlFor="mf-region"><Tlt id="settings.memory.field.region" /></label>
                    <select className="in" id="mf-region" value={region} onChange={(event) => setRegion(event.target.value)}>
                        {AWS_REGIONS.map((option) => <option key={option} value={option}>{regionLabel(option)}</option>)}
                    </select>
                </div>
                <div className="f">
                    <label className="lbl" htmlFor="mf-bucket"><Tlt id="settings.memory.field.bucket" /></label>
                    <input className="in" id="mf-bucket" value={bucket} onChange={(event) => setBucket(event.target.value)} autoComplete="off" spellCheck={false} />
                </div>
            </div>
            {!manual && (
                <div role="radiogroup" aria-label={getText(<Tlt id="settings.memory.field.bucket" />)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {[true, false].map((create) => (
                        <button key={String(create)} type="button" role="radio" aria-checked={createBucket === create} className={`chip${createBucket === create ? " on" : ""}`} onClick={() => setCreateBucket(create)}>
                            <Tlt id={create ? "settings.memory.bucket.create" : "settings.memory.bucket.existing"} />
                        </button>
                    ))}
                </div>
            )}
            <div className="f">
                <label className="lbl" htmlFor="mf-kms"><Tlt id="settings.memory.field.kmsKey" /></label>
                <input className="in" id="mf-kms" value={kmsKey} onChange={(event) => setKmsKey(event.target.value)} placeholder="arn:aws:kms:ap-southeast-1:[ACCOUNT ID]:key/…" autoComplete="off" spellCheck={false} />
            </div>

            {!manual ? (
                <>
                    <p className="help"><Tlt id="settings.memory.connectNote" /></p>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                        <button className="btn primary sm" type="button" disabled={busy || !bucket.trim()} onClick={connect}><Tlt id="settings.memory.connect" /></button>
                        <button className="btn ghost sm" type="button" onClick={() => setManual(true)}><Tlt id="settings.memory.manual.show" /></button>
                    </div>
                </>
            ) : (
                <>
                    {!memory.connectAvailable && <p className="help"><Tlt id="settings.memory.connectUnavailable" /></p>}
                    <p className="help"><Tlt id="settings.memory.manual.help" /></p>
                    {!policies ? (
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            <button className="btn secondary sm" type="button" disabled={busy || !bucket.trim()} onClick={showPolicies}><Tlt id="settings.memory.manual.policies" /></button>
                            {memory.connectAvailable && <button className="btn ghost sm" type="button" onClick={() => setManual(false)}><Tlt id="settings.memory.manual.hide" /></button>}
                        </div>
                    ) : (
                        <>
                            <div className="kv"><span><Tlt id="settings.memory.manual.externalId" /></span><span className="mono" style={{ fontSize: 12 }}>{policies.externalId}</span></div>
                            <div className="kv"><span><Tlt id="settings.memory.manual.platformRole" /></span><span className="mono" style={{ fontSize: 12, overflowWrap: "anywhere" }}>{policies.platformRoleArn}</span></div>
                            {(["trust", "permissions"] as const).map((kind) => {
                                const text = kind === "trust" ? policies.trustPolicy : policies.permissionsPolicy;
                                return (
                                    <div key={kind} className="f">
                                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                            <span className="lbl"><Tlt id={`settings.memory.manual.${kind}`} /></span>
                                            <button className="btn ghost sm" type="button" onClick={() => copy(text, getText(<Tlt id="settings.memory.manual.copied" />))}><Tlt id="settings.memory.manual.copy" /></button>
                                        </div>
                                        <pre className="code" style={{ maxHeight: 220, overflow: "auto", fontSize: 12, lineHeight: "18px" }}>{text}</pre>
                                    </div>
                                );
                            })}
                            <div className="f">
                                <label className="lbl" htmlFor="mf-role"><Tlt id="settings.memory.field.roleArn" /></label>
                                <input className="in" id="mf-role" value={roleArn} onChange={(event) => setRoleArn(event.target.value)} placeholder="arn:aws:iam::[ACCOUNT ID]:role/agent-memory" autoComplete="off" spellCheck={false} />
                            </div>
                            <p className="help"><Tlt id="settings.memory.versioning" /></p>
                            {result && <TestResults result={result} />}
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                <button className="btn secondary sm" type="button" disabled={busy || !roleArn.trim()} onClick={test}><Tlt id="settings.memory.test" /></button>
                                <button className="btn primary sm" type="button" disabled={busy || !result?.ok} onClick={save}><Tlt id="settings.memory.use" /></button>
                            </div>
                        </>
                    )}
                </>
            )}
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
                    <div>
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
    const [result, setResult] = useState<MemoryTestResponse>();
    const [testing, setTesting] = useState(false);
    const settable = memory.status !== MemoryStatus.ACTIVE;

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
            const response = await getAPI(CompanySettingsApi).testMemory({});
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
            <Heading id="mema-h" title="settings.memory.title" help="settings.memory.help" status={memory.status} />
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
