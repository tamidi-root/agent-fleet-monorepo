import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useState } from "react";

import { CompanySettingsApi, MemoryProvider, type SettingsMemory } from "common";

import { notify } from "../helpers/notify";

type FieldKey = "bucket" | "location" | "principal" | "extra" | "secretKey";
type Values = Record<FieldKey, string>;

interface FieldSpec {
    key: FieldKey;
    label: string;
    placeholder?: string;
    initial?: string;
    secret?: boolean;
}

const PROVIDERS = [MemoryProvider.AWS, MemoryProvider.GCP, MemoryProvider.AZURE, MemoryProvider.S3_COMPATIBLE];

//-- each provider's fields in the design's order, mapped onto bucket / location / principal / extra
const FIELDS: Record<MemoryProvider, FieldSpec[]> = {
    [MemoryProvider.AWS]: [
        { key: "bucket", label: "bucket", placeholder: "yourcompany-agent-memory" },
        { key: "location", label: "region", initial: "ap-southeast-1" },
        { key: "principal", label: "roleArn", placeholder: "arn:aws:iam::[ACCOUNT ID]:role/agent-memory" },
        { key: "extra", label: "kmsKey", placeholder: "alias/agent-memory" },
    ],
    [MemoryProvider.GCP]: [
        { key: "bucket", label: "bucket", placeholder: "yourcompany-agent-memory" },
        { key: "extra", label: "projectId", placeholder: "[PROJECT ID]" },
        { key: "principal", label: "serviceAccount", placeholder: "agent-memory@[project].iam.gserviceaccount.com" },
        { key: "location", label: "location", initial: "asia-southeast1" },
    ],
    [MemoryProvider.AZURE]: [
        { key: "location", label: "storageAccount", placeholder: "yourcompanymemory" },
        { key: "bucket", label: "container", placeholder: "agent-memory" },
        { key: "extra", label: "tenantId", placeholder: "[DIRECTORY ID]" },
        { key: "principal", label: "clientId", placeholder: "[APP ID]" },
    ],
    [MemoryProvider.S3_COMPATIBLE]: [
        { key: "location", label: "endpoint", placeholder: "https://s3.yourcompany.com" },
        { key: "bucket", label: "bucket", placeholder: "agent-memory" },
        { key: "principal", label: "accessKey", placeholder: "[ACCESS KEY]" },
        { key: "secretKey", label: "secretKey", placeholder: "[SECRET KEY]", secret: true },
    ],
};

const blank = (provider: MemoryProvider): Values => ({
    bucket: "",
    location: "",
    principal: "",
    extra: "",
    secretKey: "",
    ...Object.fromEntries(FIELDS[provider].filter((field) => field.initial).map((field) => [field.key, field.initial])),
});

const providerName = (provider: MemoryProvider) => getText(<Tlt id={`settings.memory.provider.${provider}`} />);

interface Props {
    memory: SettingsMemory;
    onChange: (memory: SettingsMemory) => void;
}

export function MemorySection({ memory, onChange }: Props) {
    const active = memory.provider;
    const [migrating, setMigrating] = useState(false);
    const [provider, setProvider] = useState(active ? PROVIDERS.find((other) => other !== active)! : MemoryProvider.AWS);
    const [values, setValues] = useState<Values>(blank(provider));
    const [saving, setSaving] = useState(false);

    const pick = (next: MemoryProvider) => {
        setProvider(next);
        setValues(blank(next));
    };

    const testAccess = () => notify({ message: getText(<Tlt id="settings.memory.testNote" />), kind: "ok" });

    const save = async () => {
        setSaving(true);
        try {
            const saved = await getAPI(CompanySettingsApi).saveMemory({
                provider,
                bucket: values.bucket.trim(),
                location: values.location.trim() || undefined,
                principal: values.principal.trim() || undefined,
                extra: values.extra.trim() || undefined,
                secretKey: values.secretKey || undefined,
            });
            if (saved) {
                const name = providerName(provider);
                notify({ message: getText(<Tlt id={migrating ? "settings.memory.moved" : "settings.memory.saved"} data={{ name }} />), kind: "ok" });
                setMigrating(false);
                setProvider(PROVIDERS.find((other) => other !== provider)!);
                onChange(saved);
            }
        } finally {
            setSaving(false);
        }
    };

    const startMigrate = () => {
        pick(PROVIDERS.find((other) => other !== active)!);
        setMigrating(true);
    };

    const form = (
        <>
            <div className="f" style={{ maxWidth: 320 }}>
                <label className="lbl" htmlFor="mp"><Tlt id={migrating ? "settings.memory.moveTo" : "settings.memory.providerLabel"} /></label>
                <select className="in" id="mp" value={provider} onChange={(event) => pick(PROVIDERS.find((other) => other === event.target.value) || provider)} style={{ fontFamily: "Inter, sans-serif" }}>
                    {PROVIDERS.map((option) => (
                        <option key={option} value={option} disabled={migrating && option === active}>
                            {migrating && option === active ? getText(<Tlt id="settings.memory.current" data={{ name: providerName(option) }} />) : providerName(option)}
                        </option>
                    ))}
                </select>
            </div>
            <div className="grid2">
                {FIELDS[provider].map((field) => (
                    <div key={field.key} className="f">
                        <label className="lbl" htmlFor={`mf-${field.key}`}><Tlt id={`settings.memory.field.${field.label}`} /></label>
                        <input
                            className="in"
                            id={`mf-${field.key}`}
                            type={field.secret ? "password" : "text"}
                            value={values[field.key]}
                            onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
                            placeholder={field.placeholder}
                            autoComplete="off"
                            spellCheck={false}
                        />
                    </div>
                ))}
            </div>
        </>
    );

    if (!active) {
        return (
            <section className="panel" aria-labelledby="mem-h">
                <div className="ph">
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <h2 id="mem-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="settings.memory.title" /></h2>
                        <p className="help"><Tlt id="settings.memory.helpUnset" /></p>
                    </div>
                    <span className="b act"><span className="d" /><Tlt id="settings.memory.notSet" /></span>
                </div>
                {form}
                <p className="help"><Tlt id="settings.memory.versioning" /></p>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button className="btn secondary sm" type="button" onClick={testAccess}><Tlt id="settings.memory.test" /></button>
                    <button className="btn primary sm" type="button" disabled={saving || !values.bucket.trim()} onClick={save}><Tlt id="settings.memory.use" /></button>
                </div>
            </section>
        );
    }

    const activeName = providerName(active);
    //-- the secret key is never stored
    const stored = (key: FieldKey) => (key === "secretKey" ? undefined : memory[key]);

    if (migrating) {
        return (
            <section className="panel" aria-labelledby="mig-h" style={{ borderColor: "var(--line-200)" }}>
                <div className="ph">
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <h2 id="mig-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="settings.memory.migrateTitle" /></h2>
                        <p className="help"><Tlt id="settings.memory.migrateHelp" data={{ name: activeName }} /></p>
                    </div>
                    <button className="btn ghost sm" type="button" onClick={() => setMigrating(false)}><Tlt id="settings.memory.cancel" /></button>
                </div>
                {form}
                <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "14px 16px", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}>
                    <span className="lbl"><Tlt id="settings.memory.steps" /></span>
                    {[1, 2, 3, 4].map((step) => (
                        <span key={step} className="help">
                            <span className="mono" style={{ color: "var(--signal-text)" }}>0{step}</span> <Tlt id={`settings.memory.step${step}`} />
                        </span>
                    ))}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    <span className="meta"><Tlt id="settings.memory.pause" /></span>
                    <div style={{ display: "flex", gap: 8 }}>
                        <button className="btn secondary sm" type="button" onClick={testAccess}><Tlt id="settings.memory.test" /></button>
                        <button className="btn primary sm" type="button" disabled={saving || !values.bucket.trim()} onClick={save}><Tlt id="settings.memory.start" /></button>
                    </div>
                </div>
            </section>
        );
    }

    return (
        <section className="panel" aria-labelledby="mema-h">
            <div className="ph">
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <h2 id="mema-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="settings.memory.title" /></h2>
                    <p className="help"><Tlt id="settings.memory.helpActive" /></p>
                </div>
                <span className="b okb"><span className="d" /><Tlt id="settings.memory.active" /></span>
            </div>
            <div className="kv"><span><Tlt id="settings.memory.provider" /></span><span>{activeName}</span></div>
            {FIELDS[active]
                .filter((field) => stored(field.key))
                .map((field) => (
                    <div key={field.key} className="kv">
                        <span style={{ textTransform: "lowercase" }}><Tlt id={`settings.memory.field.${field.label}`} /></span>
                        <span className="mono" style={{ fontSize: 12 }}>{stored(field.key)}</span>
                    </div>
                ))}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingTop: 4 }}>
                <button className="btn secondary sm" type="button" onClick={testAccess}><Tlt id="settings.memory.test" /></button>
                <button className="btn ghost sm" type="button" onClick={startMigrate}><Tlt id="settings.memory.migrate" /></button>
            </div>
        </section>
    );
}
