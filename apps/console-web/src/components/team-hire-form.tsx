import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Icon } from "ui";

import { AgentApi, formatCents, type HireCatalog, Role, slugify } from "common";

import { type AvatarDraft, useAvatarUpload, usePreviewCleanup } from "./team-avatar-upload";
import { useReloadCompany } from "./console-shell";
import { SkillPicker } from "./team-skill-picker";
import { Loading } from "./loading";
import { sealMailboxPassword } from "../helpers/project-content";

const PRESETS = {
    secretary: ["organized", "brief", "warm"],
    agent: ["careful", "pragmatic", "curious", "strict"],
} as const;

const AGENT_ROLES = [Role.PROJECT_MANAGER, Role.ENGINEER] as const;

//-- every item must be done before an agent is set up (the Company page checklist)
const SETUP = [
    { key: "computers", sec: "computers" },
    { key: "aiProviders", sec: "ai" },
    { key: "memory", sec: "memory" },
] as const;
const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;

export const isAgentEmail = (email: string, domain: string) => {
    const [local, host, extra] = email.trim().toLowerCase().split("@");
    return extra === undefined && !!local && LOCAL_PART.test(local) && host === domain;
};

//-- The hire form for both the secretary (role fixed) and agents (project manager or engineer).
export function HireForm({ mode }: { mode: "secretary" | "agent" }) {
    const navigator = useNavigator();
    const reloadCompany = useReloadCompany();
    const [language] = useLanguage();
    const [catalog, setCatalog] = useState<HireCatalog>();
    const [name, setName] = useState("");
    const [personality, setPersonality] = useState("");
    const [role, setRole] = useState<Role>(() => {
        if (mode === "secretary") return Role.SECRETARY;
        //-- ?role=PROJECT_MANAGER|ENGINEER preselects the role; anything else is an engineer
        const asked = navigator.getQueries().role;
        return AGENT_ROLES.find((item) => item === asked) || Role.ENGINEER;
    });
    const [extra, setExtra] = useState<string[]>([]);
    const [email, setEmail] = useState("");
    const [emailEdited, setEmailEdited] = useState(false);
    const [password, setPassword] = useState("");
    const [avatar, setAvatar] = useState<AvatarDraft>();
    const [hiring, setHiring] = useState(false);
    const avatarUpload = useAvatarUpload(setAvatar);
    usePreviewCleanup(avatar?.preview);

    const text = (id: string, data?: Record<string, string>) => getText(<Tlt id={id} data={data} />, language);
    const presets = PRESETS[mode];

    useEffect(() => {
        (async () => {
            const result = await getAPI(AgentApi).getCatalog();
            if (result) {
                setCatalog(result);
                setExtra(result.roles.find((item) => item.role === role)?.defaults || []);
                setPersonality((current) => current || text(`team.hire.presetText.${presets[0]}`));
            }
        })();
    }, []);

    if (!catalog) {
        return <Loading page />;
    }

    const domain = catalog.emailDomain;
    const roleSkills = catalog.roles.find((item) => item.role === role)!;
    const shownEmail = emailEdited ? email : name.trim() && slugify(name) ? `${slugify(name)}@${domain}` : "";
    const emailOk = isAgentEmail(shownEmail, domain);
    //-- `available` is missing from a backend older than the web app
    const offered = [...roleSkills.defaults, ...(roleSkills.available ?? [])];
    const selected = extra.filter((skillId) => offered.includes(skillId) && !roleSkills.required.includes(skillId) && catalog.skills.some((skill) => skill.skillId === skillId));
    const secretaryTaken = mode === "secretary" && catalog.hasSecretary;
    const full = catalog.agentCount >= catalog.maxAgents;
    const ready = !!name.trim() && emailOk && !secretaryTaken && !full && !hiring && !avatarUpload.uploading;
    const initial = name.trim().charAt(0).toUpperCase();
    const roleName = text(`team.role.${role}`);

    const pickRole = (next: Role) => {
        setRole(next);
        setExtra(catalog.roles.find((item) => item.role === next)?.defaults || []);
    };

    const toggle = (skillId: string) => setExtra(selected.includes(skillId) ? selected.filter((id) => id !== skillId) : [...selected, skillId]);

    const go = (path: string) => (event: React.MouseEvent) => {
        event.preventDefault();
        navigator.navigate(path);
    };

    const hire = async () => {
        if (!ready) return;
        setHiring(true);
        try {
            const result = await getAPI(AgentApi).hireAgent({
                name: name.trim(),
                personality: personality.trim(),
                role,
                skills: selected,
                email: shownEmail.trim().toLowerCase(),
                emailSecret: password ? await sealMailboxPassword(shownEmail, password) : undefined,
                avatar: avatar?.key,
            });
            if (result) {
                await reloadCompany();
                navigator.navigate(`/team/${result.id}`);
            }
        } finally {
            setHiring(false);
        }
    };

    const heading = (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span className="lbl">
                <a href="/team" onClick={go("/team")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="team.crumb" /></a> / <Tlt id={`team.hire.${mode}.crumb`} />
            </span>
            <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id={`team.hire.${mode}.title`} /></h1>
            <p style={{ margin: 0, color: "var(--ink-muted)", maxWidth: 640 }}><Tlt id={`team.hire.${mode}.intro`} /></p>
        </div>
    );

    //-- an agent takes the company's memory and embedding settings when it is set up: finish the setup first
    if (SETUP.some((item) => !catalog.setup[item.key])) {
        return (
            <>
                {heading}
                <section className="panel" aria-labelledby="su-h" style={{ maxWidth: 720, gap: 16 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <h2 id="su-h" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="team.hire.setup.title" /></h2>
                        <span className="help"><Tlt id="team.hire.setup.help" /></span>
                    </div>
                    <div>
                        {SETUP.map((item) => (
                            <div key={item.key} className="kv" style={{ alignItems: "center" }}>
                                <span><Tlt id={`company.setup.${item.key}`} /></span>
                                {catalog.setup[item.key] ? (
                                    <span className="cap"><span className="y">✓</span> <Tlt id="team.hire.setup.done" /></span>
                                ) : (
                                    <a className="btn secondary" href={`/company/settings?sec=${item.sec}`} onClick={go(`/company/settings?sec=${item.sec}`)} style={{ height: 32 }}>
                                        <Tlt id="company.setup.setUp" />
                                    </a>
                                )}
                            </div>
                        ))}
                    </div>
                </section>
            </>
        );
    }

    return (
        <>
            {heading}

            <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start" }}>
                <div style={{ flex: "999 1 560px", minWidth: 0, display: "flex", flexDirection: "column", gap: 24 }}>
                    {(secretaryTaken || full) && (
                        <div className="warn" role="note">
                            <span><Tlt id={secretaryTaken ? "team.hire.secretaryTaken" : "team.hire.full"} data={{ max: String(catalog.maxAgents) }} /></span>
                        </div>
                    )}

                    <section className="panel" aria-labelledby="s1">
                        <div className="sec">
                            <span className="mono" style={{ color: "var(--signal-text)", fontSize: 12 }}>01</span>
                            <h2 id="s1" className="mono" style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 500 }}><Tlt id="team.hire.identity" /></h2>
                        </div>

                        <div style={{ display: "flex", gap: 20, alignItems: "flex-end", flexWrap: "wrap" }}>
                            <div aria-hidden="true" style={{ width: 72, height: 72, boxSizing: "border-box", overflow: "hidden", borderRadius: 4, background: "var(--bg-300)", border: `1px ${initial || avatar ? "solid" : "dashed"} var(--line-200)`, display: "flex", alignItems: "center", justifyContent: "center", font: '500 28px "JetBrains Mono", monospace' }}>
                                {avatar ? <img src={avatar.preview} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : initial}
                            </div>
                            <div className="f" style={{ flex: "1 1 220px" }}>
                                <label className="lbl" htmlFor="nm"><Tlt id="team.hire.name" /></label>
                                <input className="in" id="nm" value={name} maxLength={64} autoFocus onChange={(event) => setName(event.target.value)} />
                            </div>
                            {avatarUpload.buttons({ hasAvatar: !!avatar, onRemove: () => setAvatar(undefined) })}
                        </div>
                        {avatarUpload.message}

                        <div className="f">
                            <label className="lbl" htmlFor="pers"><Tlt id="team.hire.personality" /></label>
                            <textarea id="pers" className="in" value={personality} maxLength={2048} onChange={(event) => setPersonality(event.target.value)} style={{ height: 96, padding: "10px 12px", resize: "vertical", lineHeight: "22px" }} />
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                <span className="help" style={{ alignSelf: "center" }}><Tlt id="team.hire.startFrom" /></span>
                                {presets.map((key) => (
                                    <button key={key} className="chip" type="button" onClick={() => setPersonality(text(`team.hire.presetText.${key}`))}>
                                        <Tlt id={`team.hire.preset.${key}`} />
                                    </button>
                                ))}
                            </div>
                        </div>

                        {mode === "secretary" ? (
                            <div className="f">
                                <span className="lbl"><Tlt id="team.hire.roleFixed" /></span>
                                <div className="opt on" aria-label={text("team.hire.roleFixedAria")} style={{ cursor: "default" }}>
                                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                        <span className="mono" style={{ fontSize: 15, fontWeight: 500 }}>{roleName}</span>
                                        <span style={{ color: "var(--signal-text)", display: "flex" }}><Icon name="lock" size={14} /></span>
                                    </div>
                                    <span className="help" style={{ color: "var(--ink-muted)" }}><Tlt id="team.roleDesc.SECRETARY" /></span>
                                </div>
                                <span className="help"><Tlt id="team.hire.secretaryRule" /></span>
                            </div>
                        ) : (
                            <div className="f">
                                <span className="lbl"><Tlt id="team.hire.rolePermanent" /></span>
                                <div role="radiogroup" aria-label={text("team.hire.role")} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
                                    {AGENT_ROLES.map((item) => (
                                        <label key={item} className={`opt ${item === role ? "on" : ""}`}>
                                            <input type="radio" name="role" checked={item === role} onChange={() => pickRole(item)} />
                                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                                <span className="mono" style={{ fontSize: 15, fontWeight: 500 }}><Tlt id={`team.role.${item}`} /></span>
                                                <span className="mk" />
                                            </div>
                                            <span className="help" style={{ color: "var(--ink-muted)" }}><Tlt id={`team.roleDesc.${item}`} /></span>
                                        </label>
                                    ))}
                                </div>
                                <span className="help"><Tlt id="team.hire.roleRule" /></span>
                            </div>
                        )}

                        <div className="f">
                            <span className="lbl"><Tlt id="team.hire.skills" /></span>
                            <SkillPicker role={role} required={roleSkills.required} offered={offered} catalog={catalog.skills} selected={selected} onToggle={toggle} />
                            <span className="help"><Tlt id="team.hire.skillsRule" /></span>
                        </div>

                        <div className="f">
                            <span className="lbl"><Tlt id="team.hire.firstContact" /></span>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16 }}>
                                <div className="f">
                                    <label className="help" htmlFor="em" style={{ color: "var(--ink-muted)" }}><Tlt id="team.hire.email" /></label>
                                    <input
                                        className={`in mono ${shownEmail && !emailOk ? "bad" : ""}`}
                                        id="em"
                                        value={shownEmail}
                                        placeholder={`name@${domain}`}
                                        aria-invalid={!!shownEmail && !emailOk}
                                        onChange={(event) => {
                                            setEmailEdited(true);
                                            setEmail(event.target.value);
                                        }}
                                        style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 13 }}
                                    />
                                    {shownEmail && !emailOk && <span className="help" style={{ color: "var(--danger)" }}><Tlt id="team.hire.emailDomain" data={{ domain }} /></span>}
                                </div>
                                <div className="f">
                                    <label className="help" htmlFor="pw" style={{ color: "var(--ink-muted)" }}><Tlt id="team.hire.password" /></label>
                                    <input className="in" id="pw" type="password" value={password} placeholder={text("team.hire.passwordPlaceholder")} autoComplete="off" onChange={(event) => setPassword(event.target.value)} style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 13 }} />
                                    <span className="help"><Tlt id="team.hire.passwordHelp" /></span>
                                </div>
                            </div>
                        </div>
                    </section>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 12, flexWrap: "wrap" }}>
                        <a className="btn ghost" href="/team" onClick={go("/team")}><Tlt id="team.cancel" /></a>
                        <button className="btn primary" type="button" disabled={!ready} onClick={hire}><Tlt id={`team.hire.${mode}.submit`} /></button>
                    </div>
                </div>

                <aside aria-label={text("team.hire.summary")} style={{ flex: "1 1 280px", minWidth: 0, position: "relative", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4, padding: 24 }}>
                    <span className="lbl"><Tlt id="team.hire.summaryLabel" /></span>
                    <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "16px 0 8px" }}>
                        <span aria-hidden="true" style={{ width: 40, height: 40, boxSizing: "border-box", overflow: "hidden", borderRadius: 2, background: "var(--bg-300)", border: `1px ${initial || avatar ? "solid" : "dashed"} var(--line-200)`, display: "flex", alignItems: "center", justifyContent: "center", font: '500 16px "JetBrains Mono", monospace' }}>
                            {avatar ? <img src={avatar.preview} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : initial}
                        </span>
                        <div>
                            <div style={{ fontWeight: 600 }}>{name.trim() || "—"}</div>
                            <div className="cap">{roleName}</div>
                        </div>
                    </div>
                    <div className="kv"><span><Tlt id="team.hire.sum.email" /></span><span className="mono" style={{ fontSize: 12, overflowWrap: "anywhere", textAlign: "right" }}>{shownEmail || "—"}</span></div>
                    <div className="kv"><span><Tlt id="team.hire.sum.skills" /></span><span><Tlt id="team.hire.sum.skillCount" data={{ total: String(roleSkills.required.length + selected.length), required: String(roleSkills.required.length) }} /></span></div>
                    <div className="kv"><span><Tlt id="team.hire.sum.budget" /></span><span><Tlt id="team.hire.sum.perMonth" data={{ amount: formatCents(catalog.budgetCents) }} /></span></div>
                    <div className="kv"><span><Tlt id="team.hire.sum.computer" /></span><span style={{ color: "var(--ink-faint)" }}><Tlt id="team.hire.sum.nextStep" /></span></div>
                    <div className="kv"><span><Tlt id="team.hire.sum.project" /></span><span style={{ color: "var(--ink-faint)" }}><Tlt id={mode === "secretary" ? "team.allProjects" : "team.hire.sum.later"} /></span></div>
                    <p className="help" style={{ margin: "16px 0 0" }}><Tlt id="team.hire.after" /></p>
                </aside>
            </div>
        </>
    );
}
