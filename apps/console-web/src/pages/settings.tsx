import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { CompanySettingsApi, type CompanySettings } from "common";

import { useReloadCompany } from "../components/console-shell";
import { AiSection } from "../components/settings-ai";
import { ComputersSection } from "../components/settings-computers";
import { EmailSection } from "../components/settings-email";
import { MemorySection } from "../components/settings-memory";

import "./settings.css";

const SECTIONS = ["email", "computers", "ai", "memory"] as const;
type Section = (typeof SECTIONS)[number];

const isSection = (value?: string): value is Section => SECTIONS.some((section) => section === value);

export default function SettingsPage() {
    const navigator = useNavigator();
    const reloadCompany = useReloadCompany();
    const query = navigator.getQueries().sec;
    const sec: Section = isSection(query) ? query : "computers";
    const [settings, setSettings] = useState<CompanySettings>();
    //-- the full registration token, only right after it was made
    const [token, setToken] = useState<string>();
    const [rotated, setRotated] = useState(false);

    useEffect(() => {
        (async () => {
            const result = await getAPI(CompanySettingsApi).getSettings();
            if (result) {
                setSettings(result);
                setToken(result.computers.token);
            }
        })();
    }, []);

    const update = (patch: Partial<CompanySettings>) => {
        setSettings((current) => current && { ...current, ...patch });
        reloadCompany();
    };

    const rotate = async () => {
        const result = await getAPI(CompanySettingsApi).rotateToken();
        if (result && settings) {
            setToken(result.token);
            setRotated(true);
            setSettings({ ...settings, computers: { ...settings.computers, tokenLast4: result.tokenLast4 } });
        }
    };

    const flags: Partial<Record<Section, { text: string; cls: string }>> = {};
    const missingPasswords = settings?.email.mailboxes.filter((mailbox) => !mailbox.hasPassword).length || 0;
    if (missingPasswords) flags.email = { text: String(missingPasswords), cls: "act" };
    if (settings && !settings.memory.provider) flags.memory = { text: "!", cls: "act" };

    return (
        <div className="pg-settings af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl">
                    <a
                        href="/company"
                        onClick={(event) => {
                            event.preventDefault();
                            navigator.navigate("/company");
                        }}
                        style={{ color: "var(--ink-muted)", textDecoration: "none" }}>
                        <Tlt id="settings.crumb" />
                    </a>{" "}
                    / <Tlt id="settings.crumbHere" />
                </span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="settings.title" /></h1>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 32, alignItems: "flex-start" }}>
                <nav className="sub" aria-label={getText(<Tlt id="settings.sections" />)} style={{ flex: "1 1 200px", maxWidth: "100%", display: "flex", flexDirection: "column", gap: 2 }}>
                    {SECTIONS.map((id) => (
                        <button key={id} type="button" className={id === sec ? "on" : ""} aria-current={id === sec ? "page" : undefined} onClick={() => navigator.navigate({ sec: id }, { mergeQueries: true, replace: true })}>
                            <Tlt id={`settings.sec.${id}`} />
                            {flags[id] && <span className={`b ${flags[id].cls}`} style={{ padding: "1px 6px" }}><span className="d" />{flags[id].text}</span>}
                        </button>
                    ))}
                </nav>

                <div style={{ flex: "999 1 560px", minWidth: 0, display: "flex", flexDirection: "column", gap: 24 }}>
                    {settings && sec === "email" && <EmailSection email={settings.email} />}
                    {settings && sec === "computers" && (
                        <ComputersSection tokenLast4={settings.computers.tokenLast4} token={token} rotated={rotated} computers={settings.computers.computers} onRotate={rotate} />
                    )}
                    {settings && sec === "ai" && <AiSection ai={settings.ai} onChange={(ai) => update({ ai })} />}
                    {settings && sec === "memory" && <MemorySection memory={settings.memory} onChange={(memory) => update({ memory })} />}
                </div>
            </div>
        </div>
    );
}
