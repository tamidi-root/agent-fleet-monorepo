import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Icon } from "ui";

import {
    AgentApi,
    AgentKeyApi,
    type AgentKeyInfo,
    type ComputerKeyInfo,
    AgentKeyStatus,
    RealtimeEventType,
    type AgentDetail,
    type AgentMemory,
    AgentStatus,
    type ComputerOption,
    isAgentInactive,
    WindDownIntent,
    ComputerStatus,
    formatAge,
    formatCents,
    formatDate,
    type HireCatalog,
    Role,
} from "common";

import { useIsOwner, useReloadCompany } from "../components/console-shell";
import { ProjectsDialog } from "../components/projects-common";
import { ConfirmDialog } from "../components/projects-dialogs";
import { SkillPicker } from "../components/team-skill-picker";
import { type AvatarDraft, useAvatarUpload, usePreviewCleanup } from "../components/team-avatar-upload";
import { AgentAvatar, StatusBadge } from "../components/team-status";
import { AgentChannels } from "../components/team-agent-channels";
import { AgentMemoryTab, memoryTabNote } from "../components/team-agent-memory";
import { useChatPanel } from "../helpers/chat-panel";
import { requestKeySync } from "../helpers/key-sync";
import { useRealtime } from "../helpers/realtime";
import { Loading } from "../components/loading";
import { sealMailboxPassword } from "../helpers/project-content";

import "./agent-setup.css";

type Tab = "basic" | "comms" | "memory";
type Text = (id: string, data?: Record<string, string>) => string;

const TABS: Tab[] = ["basic", "comms", "memory"];

const isTab = (value?: string): value is Tab => TABS.some((tab) => tab === value);

//-- "4m ago", "just now", or a date for older timestamps
const ago = (timestamp: number | undefined, text: Text) => {
    const age = formatAge(timestamp);
    if (!age) return "";
    if (age === "now") return text("team.justNow");
    return /^\d+[mhd]$/.test(age) ? text("team.ago", { age }) : age;
};

export default function AgentSetupPage() {
    const navigator = useNavigator();
    const reloadCompany = useReloadCompany();
    const owner = useIsOwner();
    const [language] = useLanguage();
    const id = navigator.getParams().id;
    const wantsComputer = navigator.getQueries().edit === "computer";

    const [agent, setAgent] = useState<AgentDetail>();
    const [computers, setComputers] = useState<ComputerOption[]>();
    const [catalog, setCatalog] = useState<HireCatalog>();
    //-- ?tab= opens a tab directly (e.g. /team/<id>?tab=memory)
    const queryTab = navigator.getQueries().tab;
    const { openChat } = useChatPanel();
    const tab: Tab = isTab(queryTab) ? queryTab : "basic";
    const setTab = (next: Tab) => navigator.navigate({ tab: next }, { mergeQueries: true, replace: true });
    const [memory, setMemory] = useState<AgentMemory>();
    const [busy, setBusy] = useState(false);

    const [editProfile, setEditProfile] = useState(false);
    const [draftName, setDraftName] = useState("");
    const [draftPersonality, setDraftPersonality] = useState("");
    const [editBudget, setEditBudget] = useState(false);
    const [draftBudget, setDraftBudget] = useState("");
    const [draftAvatar, setDraftAvatar] = useState<AvatarDraft>();
    const [avatarRemoved, setAvatarRemoved] = useState(false);
    const avatarUpload = useAvatarUpload((draft) => {
        setDraftAvatar(draft);
        setAvatarRemoved(false);
    });
    usePreviewCleanup(draftAvatar?.preview);

    const [editSkills, setEditSkills] = useState(false);
    const [draftSkills, setDraftSkills] = useState<string[]>([]);

    const [editComputer, setEditComputer] = useState(false);
    //-- the confirm modal open, if any
    const [confirming, setConfirming] = useState<"takeBack" | "deactivate" | "delete">();
    const [draftComputer, setDraftComputer] = useState("");

    const [editEmail, setEditEmail] = useState(false);
    const [password, setPassword] = useState("");

    const text: Text = (key, data) => getText(<Tlt id={key} data={data} />, language);

    const loadComputers = async () => {
        const result = await getAPI(AgentApi).getComputers();
        result && setComputers(result.computers);
    };

    useEffect(() => {
        (async () => {
            const [detail, agentMemory] = await Promise.all([getAPI(AgentApi).getAgent(id), getAPI(AgentApi).getMemory(id), loadComputers()]);
            agentMemory && setMemory(agentMemory);
            if (detail) {
                setAgent(detail);
                setDraftComputer(detail.computer?.id || "");
                //-- "Give computer" on the team list opens the assignment for an agent without one
                setEditComputer(wantsComputer && !detail.computer);
                //-- an old link to the chat tab opens the chat panel
                if (queryTab === "chat") {
                    openChat(detail);
                    setTab("basic");
                }
            }
        })();
    }, [id]);

    //-- the agent's key on its computer: waiting to be made, waiting for the pairing code, or confirmed
    const [agentKey, setAgentKey] = useState<AgentKeyInfo>();
    const [computerKey, setComputerKey] = useState<ComputerKeyInfo>();
    const computerId = agent?.computer?.id;
    //-- the key is made by this console's key sync, and the computer's key pinned first: both arrive as events
    const [keysSeen, setKeysSeen] = useState(0);
    useRealtime([RealtimeEventType.KEY_SYNC, RealtimeEventType.COMPUTERS], () => setKeysSeen((seen) => seen + 1), undefined, !!computerId);
    useEffect(() => {
        if (!computerId) return setAgentKey(undefined);
        let stopped = false;
        const load = async () => {
            //-- this console makes the key (key sync); then it is listed here
            requestKeySync();
            const [keys, computers] = await Promise.all([getAPI(AgentKeyApi).listKeys(), getAPI(AgentKeyApi).computerKeys()]);
            const current = (keys?.keys || []).filter((key) => key.agentId === id && key.computerId === computerId).pop();
            if (!stopped) {
                setAgentKey(current);
                setComputerKey(computers?.computers.find((computer) => computer.computerId === computerId));
            }
        };
        void load();
        return () => {
            stopped = true;
        };
    }, [id, computerId, keysSeen]);

    const go = (path: string) => (event: React.MouseEvent) => {
        event.preventDefault();
        navigator.navigate(path);
    };

    if (!agent) {
        return <div className="pg-agent-setup af-page"><Loading page /></div>;
    }

    //-- deactivated (or finishing its work before it is): no new project, task or computer
    const inactive = isAgentInactive(agent.status);
    const working = agent.status === AgentStatus.WORKING || agent.status === AgentStatus.REVIEWING;
    const isSecretary = agent.role === Role.SECRETARY;
    const required = agent.skills.filter((skill) => skill.required);
    const additional = agent.skills.filter((skill) => !skill.required);
    const versionOf = (skillId: string) => agent.skills.find((skill) => skill.skillId === skillId)?.version;

    const run = async (action: () => Promise<AgentDetail | undefined>) => {
        setBusy(true);
        try {
            const updated = await action();
            updated && setAgent(updated);
            return updated;
        } finally {
            setBusy(false);
        }
    };

    //-- profile
    const startProfile = () => {
        setDraftName(agent.name);
        setDraftPersonality(agent.personality || "");
        setDraftAvatar(undefined);
        setAvatarRemoved(false);
        setEditProfile(true);
    };
    const profileOk = !!draftName.trim() && !avatarUpload.uploading;
    const avatarPreview = draftAvatar?.preview ?? (avatarRemoved ? undefined : agent.avatarUrl);
    const saveProfile = async () => {
        if (!profileOk) return;
        const updated = await run(() =>
            getAPI(AgentApi).updateAgent(agent.id, {
                name: draftName.trim(),
                personality: draftPersonality,
                avatar: draftAvatar?.key,
                removeAvatar: avatarRemoved && !draftAvatar ? true : undefined,
            }),
        );
        updated && setEditProfile(false);
    };

    //-- budget
    const startBudget = () => {
        setDraftBudget((agent.budgetCents / 100).toFixed(2));
        setEditBudget(true);
    };
    const budgetCents = Math.round(Number(draftBudget) * 100);
    const budgetOk = draftBudget.trim() !== "" && Number.isFinite(budgetCents) && budgetCents >= 0;
    const saveBudget = async () => {
        if (!budgetOk) return;
        const updated = await run(() => getAPI(AgentApi).updateAgent(agent.id, { budgetCents }));
        updated && setEditBudget(false);
    };

    //-- skills
    const startSkills = async () => {
        if (!catalog) {
            const result = await getAPI(AgentApi).getCatalog();
            if (!result) return;
            setCatalog(result);
        }
        setDraftSkills(additional.map((skill) => skill.skillId));
        setEditSkills(true);
    };
    const saveSkills = async () => {
        const updated = await run(() => getAPI(AgentApi).updateAgent(agent.id, { skills: draftSkills }));
        updated && setEditSkills(false);
    };
    const toggleAutoUpdate = () => run(() => getAPI(AgentApi).updateAgent(agent.id, { autoUpdateSkills: !agent.autoUpdateSkills }));

    //-- computer
    const startComputer = () => {
        setDraftComputer("");
        setEditComputer(true);
    };
    const saveComputer = async () => {
        if (!draftComputer) return;
        const updated = await run(() => getAPI(AgentApi).assignComputer(agent.id, { computerId: draftComputer }));
        if (updated) {
            setEditComputer(false);
            await Promise.all([loadComputers(), reloadCompany()]);
        }
    };
    const takeBack = async () => {
        const updated = await run(() => getAPI(AgentApi).takeBackComputer(agent.id));
        setConfirming(undefined);
        if (updated) {
            setEditComputer(false);
            setDraftComputer("");
            await Promise.all([loadComputers(), reloadCompany()]);
        }
    };

    //-- email
    const savePassword = async () => {
        if (!password) return;
        const emailSecret = await sealMailboxPassword(agent.email, password);
        const updated = await run(() => getAPI(AgentApi).updateAgent(agent.id, { emailSecret }));
        if (updated) {
            setPassword("");
            setEditEmail(false);
        }
    };

    //-- deactivate / reactivate / delete; a working agent finishes its work first (wind-down)
    const deactivate = async () => {
        const updated = await run(() => getAPI(AgentApi).deactivateAgent(agent.id));
        setConfirming(undefined);
        updated && (await reloadCompany());
    };
    const reactivate = async () => {
        const updated = await run(() => getAPI(AgentApi).reactivateAgent(agent.id));
        updated && (await reloadCompany());
    };
    const finishWindDown = async () => {
        const updated = await run(() => getAPI(AgentApi).finishWindDown(agent.id));
        updated && (await Promise.all([loadComputers(), reloadCompany()]));
    };
    const remove = async () => {
        setBusy(true);
        try {
            const result = await getAPI(AgentApi).deleteAgent(agent.id);
            if (result) {
                await reloadCompany();
                navigator.navigate("/team");
            }
        } finally {
            setBusy(false);
            setConfirming(undefined);
        }
    };

    const tabCount = (item: Tab) =>
        item === "comms" && !agent.hasEmailPassword ? text("team.detail.tabs.needsPassword") : item === "memory" ? memoryTabNote(memory) : "";

    //-- one agent per computer: a computer is free, this agent's, or another agent's
    const computerRows = (computers || []).map((computer) => {
        const current = computer.id === agent.computer?.id;
        const offline = computer.status !== ComputerStatus.ONLINE;
        const taken = !!computer.agentId && !current;
        const disabled = !current && (offline || taken || !computer.ready);
        const spec = [computer.cores && text("team.detail.comp.cores", { count: String(computer.cores) }), computer.memoryGb && `${computer.memoryGb} GB`]
            .filter(Boolean)
            .join(" · ");
        const capacity = offline
            ? computer.lastSeenAt
                ? text("team.detail.comp.lastSeen", { age: ago(computer.lastSeenAt, text) })
                : text("team.detail.comp.neverSeen")
            : taken
              ? text("team.detail.comp.usedBy", { name: computer.agentName || "" })
              : !computer.ready && !current
                ? text("team.detail.comp.notReady")
                : current
                  ? text("team.detail.comp.current")
                  : text("team.detail.comp.free");
        //-- in use by another agent: danger; not usable: amber; free or this agent's: quiet
        const tone = taken ? "var(--danger)" : !offline && !computer.ready && !current ? "var(--amber)" : "var(--ink-muted)";
        return { computer, current, offline, disabled, capacity, spec, tone };
    });

    return (
        <div className="pg-agent-setup af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
                    <AgentAvatar name={agent.name} role={agent.role} status={agent.status} size={56} src={agent.avatarUrl} />
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <span className="lbl">
                            <a href="/team" onClick={go("/team")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="team.crumb" /></a> / <Tlt id="team.detail.crumb" />
                        </span>
                        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                            <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}>{agent.name}</h1>
                            <StatusBadge status={agent.status} />
                        </div>
                        <span className="meta">
                            {text(`team.roleLower.${agent.role}`)} · {agent.email} · <Tlt id="team.detail.hired" data={{ date: formatDate(agent.createdAt) }} />
                        </span>
                    </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button className="btn secondary" type="button" onClick={() => openChat(agent)}><Tlt id="team.detail.message" /></button>
                </div>
            </div>

            <div>
                <div className="tabs" role="tablist" aria-label={text("team.detail.crumb")}>
                    {TABS.map((item) => (
                        <button key={item} type="button" role="tab" className={`tab ${tab === item ? "sel" : ""}`} aria-selected={tab === item} onClick={() => setTab(item)}>
                            <Tlt id={`team.detail.tabs.${item}`} />
                            {tabCount(item) && <span className="cnt warnc">{tabCount(item)}</span>}
                        </button>
                    ))}
                </div>

                <div role="tabpanel" style={{ paddingTop: 24 }}>
                    {tab === "basic" && (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 20, alignItems: "stretch" }}>
                            <section className="card" aria-labelledby="c-profile">
                                <div className="ch">
                                    <h2 id="c-profile" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.profile.title" /></h2>
                                    <button className="btn ghost sm" type="button" onClick={startProfile}><Tlt id="team.edit" /></button>
                                </div>
                                <div>
                                    <div className="kv">
                                        <span><Tlt id="team.detail.profile.avatar" /></span>
                                        <AgentAvatar name={agent.name} role={agent.role} status={agent.status} size={20} src={agent.avatarUrl} />
                                    </div>
                                    <div className="kv"><span><Tlt id="team.detail.profile.name" /></span><span>{agent.name}</span></div>
                                    <div className="kv">
                                        <span><Tlt id="team.detail.profile.role" /></span>
                                        <span><Tlt id={`team.role.${agent.role}`} /> <span className="meta">· <Tlt id={isSecretary ? "team.detail.profile.fixed" : "team.detail.profile.permanent"} /></span></span>
                                    </div>
                                    <div className="kv">
                                        <span><Tlt id="team.detail.profile.personality" /></span>
                                        <span
                                            title={agent.personality || undefined}
                                            style={{
                                                maxWidth: 260,
                                                textAlign: "right",
                                                color: agent.personality ? undefined : "var(--ink-faint)",
                                                display: "-webkit-box",
                                                WebkitBoxOrient: "vertical",
                                                WebkitLineClamp: 4,
                                                overflow: "hidden",
                                                textOverflow: "ellipsis",
                                                overflowWrap: "anywhere",
                                            }}
                                        >
                                            {agent.personality || "—"}
                                        </span>
                                    </div>
                                </div>

                                {editProfile && (
                                    <ProjectsDialog labelledBy="ep-h" width={720} onClose={() => setEditProfile(false)}>
                                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                                            <h2 id="ep-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                                                <Tlt id="team.detail.profile.dialog" data={{ name: agent.name }} />
                                            </h2>
                                            <button className="btn ghost" type="button" aria-label={text("team.detail.comp.close")} onClick={() => setEditProfile(false)} style={{ width: 32, padding: 0 }}>
                                                <Icon name="close" size={16} />
                                            </button>
                                        </div>
                                        <div className="f">
                                            <span className="lbl"><Tlt id="team.detail.profile.avatar" /></span>
                                            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                                                <AgentAvatar name={draftName || agent.name} role={agent.role} status={agent.status} size={40} src={avatarPreview} />
                                                {avatarUpload.buttons({
                                                    hasAvatar: !!avatarPreview,
                                                    disabled: busy,
                                                    compact: true,
                                                    onRemove: () => {
                                                        setDraftAvatar(undefined);
                                                        setAvatarRemoved(true);
                                                    },
                                                })}
                                            </div>
                                            {avatarUpload.message}
                                        </div>
                                        <div className="f">
                                            <label className="lbl" htmlFor="p-name"><Tlt id="team.detail.profile.name" /></label>
                                            <input className="in" id="p-name" value={draftName} maxLength={64} onChange={(event) => setDraftName(event.target.value)} />
                                        </div>
                                        <div className="f">
                                            <label className="lbl" htmlFor="p-pers"><Tlt id="team.detail.profile.personality" /></label>
                                            <textarea className="in" id="p-pers" value={draftPersonality} maxLength={2048} onChange={(event) => setDraftPersonality(event.target.value)} style={{ width: "100%", boxSizing: "border-box", height: 200, padding: "10px 12px", lineHeight: "22px", overflowY: "auto", resize: "vertical" }} />
                                            <span className="help" style={{ alignSelf: "flex-end" }}>{draftPersonality.length} / 2048</span>
                                        </div>
                                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                                            <button className="btn ghost" type="button" onClick={() => setEditProfile(false)}><Tlt id="team.cancel" /></button>
                                            <button className="btn primary" type="button" onClick={saveProfile} disabled={!profileOk || busy}><Tlt id="team.save" /></button>
                                        </div>
                                    </ProjectsDialog>
                                )}
                            </section>

                            <section className="card" aria-labelledby="c-status">
                                <div className="ch">
                                    <h2 id="c-status" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.status.title" /></h2>
                                    <button className="btn ghost sm" type="button" onClick={startBudget}><Tlt id="team.edit" /></button>
                                </div>
                                <div>
                                    <div className="kv"><span><Tlt id="team.detail.status.status" /></span><StatusBadge status={agent.status} /></div>
                                    <div className="kv">
                                        <span><Tlt id="team.detail.status.project" /></span>
                                        {isSecretary ? <span><Tlt id="team.allProjects" /></span> : agent.projectName ? <span>{agent.projectName}</span> : <span style={{ color: "var(--ink-faint)" }}><Tlt id="team.detail.status.noProject" /></span>}
                                    </div>
                                    <div className="kv"><span><Tlt id="team.detail.status.on" /></span><span className="mono" style={{ fontSize: 12, color: agent.activity ? undefined : "var(--ink-faint)" }}>{agent.activity || "—"}</span></div>
                                    <div className="kv">
                                        <span><Tlt id="team.detail.status.lastActive" /></span>
                                        <span className="mono" style={{ fontSize: 12, color: agent.lastActiveAt ? undefined : "var(--ink-faint)" }}>{agent.lastActiveAt ? ago(agent.lastActiveAt, text) : <Tlt id="team.detail.status.never" />}</span>
                                    </div>
                                    <div className="kv"><span><Tlt id="team.detail.status.inbox" /></span><span><Tlt id="team.detail.status.inboxValue" data={{ count: String(agent.inboxCount) }} /></span></div>
                                    <div className="kv">
                                        <span><Tlt id="team.detail.profile.budget" /></span>
                                        <span className="mono" style={{ fontSize: 12 }}><Tlt id="team.detail.profile.budgetValue" data={{ spend: formatCents(agent.spendCents), budget: formatCents(agent.budgetCents) }} /></span>
                                    </div>
                                </div>
                                {editBudget && (
                                    <ProjectsDialog labelledBy="eb-h" width={480} onClose={() => setEditBudget(false)}>
                                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                                            <h2 id="eb-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                                                <Tlt id="team.detail.status.budgetDialog" data={{ name: agent.name }} />
                                            </h2>
                                            <button className="btn ghost" type="button" aria-label={text("team.detail.comp.close")} onClick={() => setEditBudget(false)} style={{ width: 32, padding: 0 }}>
                                                <Icon name="close" size={16} />
                                            </button>
                                        </div>
                                        <div className="f">
                                            <label className="lbl" htmlFor="p-budget"><Tlt id="team.detail.profile.budgetLabel" /></label>
                                            <input className="in mono" id="p-budget" inputMode="decimal" value={draftBudget} onChange={(event) => setDraftBudget(event.target.value)} onKeyDown={(event) => event.key === "Enter" && saveBudget()} />
                                            <span className="help"><Tlt id="team.detail.status.budgetSpent" data={{ spend: formatCents(agent.spendCents) }} /></span>
                                        </div>
                                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                                            <button className="btn ghost" type="button" onClick={() => setEditBudget(false)}><Tlt id="team.cancel" /></button>
                                            <button className="btn primary" type="button" onClick={saveBudget} disabled={!budgetOk || busy}><Tlt id="team.save" /></button>
                                        </div>
                                    </ProjectsDialog>
                                )}
                                {agent.windDown === WindDownIntent.DEACTIVATE && (
                                    <span className="help"><Tlt id="team.detail.status.deactivatingNote" data={{ name: agent.name, since: ago(agent.windDownSince, text) }} /></span>
                                )}
                                {/* never worked nor received messages: delete; otherwise deactivate / reactivate */}
                                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                    {agent.windDown === WindDownIntent.DEACTIVATE && (
                                        <button className="btn secondary sm" type="button" onClick={finishWindDown} disabled={busy}><Tlt id="team.detail.finishNow" /></button>
                                    )}
                                    {inactive && (
                                        <button className="btn primary sm" type="button" onClick={reactivate} disabled={busy}><Tlt id="team.detail.reactivate" /></button>
                                    )}
                                    {agent.deletable && !agent.windDown && (
                                        <button className="btn danger sm" type="button" onClick={() => setConfirming("delete")} disabled={busy}><Tlt id="team.detail.delete" /></button>
                                    )}
                                    {!agent.deletable && !inactive && (
                                        <button className="btn danger sm" type="button" onClick={() => setConfirming("deactivate")} disabled={busy || !!agent.windDown}><Tlt id="team.detail.deactivate" /></button>
                                    )}
                                </div>
                            </section>

                            <section className="card" aria-labelledby="c-skills">
                                <div className="ch">
                                    <h2 id="c-skills" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.skills.title" /></h2>
                                    {editSkills ? (
                                            <span style={{ display: "flex", gap: 8 }}>
                                                <button className="btn ghost sm" type="button" onClick={() => setEditSkills(false)}><Tlt id="team.cancel" /></button>
                                                <button className="btn primary sm" type="button" onClick={saveSkills} disabled={busy}><Tlt id="team.save" /></button>
                                            </span>
                                        ) : (
                                            <button className="btn ghost sm" type="button" onClick={startSkills}><Tlt id="team.edit" /></button>
                                        )}
                                </div>
                                {editSkills && catalog ? (
                                    <SkillPicker
                                            bare
                                            role={agent.role}
                                            required={catalog.roles.find((item) => item.role === agent.role)?.required || required.map((skill) => skill.skillId)}
                                            offered={[
                                            ...(catalog.roles.find((item) => item.role === agent.role)?.defaults || []),
                                            ...(catalog.roles.find((item) => item.role === agent.role)?.available ?? []),
                                            ...additional.map((skill) => skill.skillId),
                                        ]}
                                            catalog={catalog.skills}
                                            selected={draftSkills}
                                            onToggle={(skillId) => setDraftSkills(draftSkills.includes(skillId) ? draftSkills.filter((item) => item !== skillId) : [...draftSkills, skillId])}
                                            labelOf={(skillId) => {
                                                const version = versionOf(skillId) ?? catalog.skills.find((skill) => skill.skillId === skillId)?.currentVersion;
                                                return version ? `${skillId}@${version}` : skillId;
                                            }}
                                        />
                                ) : (
                                    <>
                                        {required.length > 0 && (
                                            <>
                                                <span className="help" style={{ color: "var(--ink-muted)" }}><Tlt id="team.skills.requiredBy" data={{ role: text(`team.role.${agent.role}`) }} /></span>
                                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                                    {required.map((skill) => (
                                                        <span key={skill.skillId} className="chip" title={skill.currentVersion && skill.currentVersion > skill.version ? text("team.detail.skills.newer", { version: String(skill.currentVersion) }) : undefined}>
                                                            <Icon name="lock" size={11} strokeWidth={2} />
                                                            {skill.skillId}@{skill.version}
                                                        </span>
                                                    ))}
                                                </div>
                                                <div style={{ height: 1, background: "var(--line-100)" }} role="separator" />
                                            </>
                                        )}
                                        <span className="help" style={{ color: "var(--ink-muted)" }}><Tlt id="team.detail.skills.additional" /></span>
                                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                            {additional.length ? (
                                                additional.map((skill) => (
                                                    <span key={skill.skillId} className="chip x" title={skill.currentVersion && skill.currentVersion > skill.version ? text("team.detail.skills.newer", { version: String(skill.currentVersion) }) : undefined}>
                                                        {skill.skillId}@{skill.version}
                                                    </span>
                                                ))
                                            ) : (
                                                <span className="meta"><Tlt id="team.detail.skills.none" /></span>
                                            )}
                                        </div>
                                    </>
                                )}
                                        <div style={{ height: 1, background: "var(--line-100)" }} role="separator" />
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                                    <span id="au-l" style={{ fontSize: 13, color: "var(--ink)" }}><Tlt id="team.detail.skills.autoUpdate" /></span>
                                    <button className="tg" type="button" role="switch" aria-checked={agent.autoUpdateSkills} aria-labelledby="au-l" onClick={toggleAutoUpdate} disabled={busy} />
                                </div>
                                <span className="help"><Tlt id={agent.autoUpdateSkills ? "team.detail.skills.autoOn" : "team.detail.skills.autoOff"} data={{ name: agent.name }} /></span>
                            </section>

                            <div style={{ gridColumn: "1 / -1", display: "flex", flexWrap: "wrap", gap: 20, alignItems: "stretch" }}>
                                <section className="card" aria-labelledby="c-comp" style={{ flex: "2 1 560px", minWidth: 0 }}>
                                    <div className="ch">
                                        <h2 id="c-comp" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.comp.title" /></h2>
                                        {agent.computer && !agent.windDown && (
                                            <button className="btn danger sm" type="button" onClick={() => setConfirming("takeBack")} disabled={busy}><Tlt id="team.detail.comp.takeBack" /></button>
                                        )}
                                    </div>

                                    {computers && !computers.length && !agent.computer && !inactive ? (
                                        <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                                            <span className="help" style={{ flex: "1 1 260px" }}><Tlt id="team.detail.comp.noComputers" /></span>
                                            <a className="btn secondary sm" href="/computers" onClick={go("/computers")}><Tlt id="team.detail.comp.addComputer" /></a>
                                        </div>
                                    ) : agent.computer ? (
                                        //-- a summary row: label above value, so the three line up whatever their height
                                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "16px 32px", alignItems: "start" }}>
                                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                                <span className="lbl"><Tlt id="team.detail.comp.computer" /></span>
                                                <span className="mono" style={{ fontSize: 13, lineHeight: "24px" }}>{agent.computer.name}</span>
                                            </div>
                                            <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
                                                <span className="lbl"><Tlt id="team.detail.comp.status" /></span>
                                                <span className={`b ${agent.computer.status === ComputerStatus.ONLINE ? "online" : "offline"}`}><span className="d" /><Tlt id={agent.computer.status === ComputerStatus.ONLINE ? "team.detail.comp.online" : "team.detail.comp.offline"} /></span>
                                            </div>
                                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                                <span className="lbl"><Tlt id="team.detail.comp.since" /></span>
                                                <span className="mono" style={{ fontSize: 13, lineHeight: "24px" }}>{formatDate(agent.computerSince) || "—"}</span>
                                            </div>
                                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                                <span className="lbl"><Tlt id="team.detail.comp.runtime" /></span>
                                                <span className="mono" style={{ fontSize: 13, lineHeight: "24px" }}>{agent.runtimeVersion || "—"}</span>
                                                {agent.runtimeSeenAt && <span className="help"><Tlt id="team.detail.comp.runtimeSeen" data={{ age: ago(agent.runtimeSeenAt, text) }} /></span>}
                                            </div>
                                        </div>
                                    ) : (
                                        <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                                            <span className="help" style={{ flex: "1 1 260px" }}><Tlt id={inactive ? "team.detail.comp.inactive" : "team.detail.comp.none"} /></span>
                                            {!inactive && <button className="btn primary sm" type="button" onClick={startComputer} disabled={!computers}><Tlt id="team.detail.comp.assign" /></button>}
                                        </div>
                                    )}

                                    {agent.computer && !agent.windDown && (
                                        <div style={{ marginTop: 16 }}>
                                            {agentKey?.status === AgentKeyStatus.ACTIVE ? (
                                                <span className="b okb"><span className="d" /><Tlt id="keys.agent.ready" /></span>
                                            ) : computerKey && !computerKey.encryptionPublicKey ? (
                                                <span className="help" style={{ color: "var(--danger)" }}><Tlt id="keys.agent.reRegister" data={{ name: agent.name, computer: agent.computer.name }} /></span>
                                            ) : (
                                                <span className="help"><Tlt id="keys.agent.waiting" data={{ name: agent.name, computer: agent.computer.name }} /></span>
                                            )}
                                        </div>
                                    )}

                                    {/* handing its computer back: waits for the agent to finish its work */}
                                    {agent.windDown === WindDownIntent.TAKE_BACK && (
                                        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 16 }}>
                                            <span className="help" style={{ flex: "1 1 260px" }}><Tlt id="team.detail.comp.returningNote" data={{ name: agent.name, since: ago(agent.windDownSince, text) }} /></span>
                                            <button className="btn secondary sm" type="button" onClick={finishWindDown} disabled={busy}><Tlt id="team.detail.finishNow" /></button>
                                        </div>
                                    )}

                                    {editComputer && !inactive && !agent.computer && (
                                        <ProjectsDialog labelledBy="gc-h" width={640} onClose={() => setEditComputer(false)}>
                                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                                                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                                    <span className="lbl"><Tlt id="team.detail.comp.title" /></span>
                                                    <h2 id="gc-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                                                        <Tlt id="team.detail.comp.dialogGive" data={{ name: agent.name }} />
                                                    </h2>
                                                </div>
                                                <button className="btn ghost" type="button" aria-label={text("team.detail.comp.close")} onClick={() => setEditComputer(false)} style={{ width: 32, padding: 0 }}>
                                                    <Icon name="close" size={16} />
                                                </button>
                                            </div>
                                            <div role="radiogroup" aria-label={text("team.detail.comp.computer")} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                                {computerRows.map(({ computer, disabled, offline, capacity, spec, tone }) => (
                                                    <label key={computer.id} className={`opt ${disabled ? "off" : draftComputer === computer.id ? "on" : ""}`}>
                                                        <input type="radio" name="env" checked={draftComputer === computer.id} disabled={disabled} onChange={() => setDraftComputer(computer.id)} />
                                                        <span className="mk" />
                                                        <div style={{ flex: "1 1 240px", display: "flex", flexDirection: "column", gap: 2 }}>
                                                            <span className="mono" style={{ fontSize: 14, fontWeight: 500 }}>{computer.name}</span>
                                                            <span className="help">{[computer.kind && text(`team.kind.${computer.kind}`), computer.os].filter(Boolean).join(" · ")}</span>
                                                            {spec && <span className="help">{spec}</span>}
                                                            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 8 }}>
                                                                <span className={`b ${offline ? "offline" : "online"}`}><span className="d" /><Tlt id={offline ? "team.detail.comp.offline" : "team.detail.comp.online"} /></span>
                                                                <span className="cap" style={{ color: tone }}>{capacity}</span>
                                                            </div>
                                                        </div>
                                                        <div className="cap" style={{ flex: "0 1 auto", alignSelf: "flex-start" }}>
                                                            <span className={computer.browser ? "y" : "n"}>browser {computer.browser ? "✓" : "✗"}</span> · <span className={computer.dockerInSandbox ? "y" : "n"}>docker-in-sandbox {computer.dockerInSandbox ? "✓" : "✗"}</span>
                                                        </div>
                                                    </label>
                                                ))}
                                            </div>
                                            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                                                <button className="btn ghost" type="button" onClick={() => setEditComputer(false)}><Tlt id="team.cancel" /></button>
                                                <button className="btn primary" type="button" onClick={saveComputer} disabled={!draftComputer || busy}><Tlt id="team.save" /></button>
                                            </div>
                                        </ProjectsDialog>
                                    )}
                                </section>
                            </div>
                        </div>
                    )}

                    {tab === "comms" && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                            <section className="card" aria-labelledby="g-common">
                                <div className="ch">
                                    <h2 id="g-common" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.comms.common" /></h2>
                                    {!editEmail && <button className="btn ghost sm" type="button" onClick={() => setEditEmail(true)}><Tlt id="team.edit" /></button>}
                                </div>
                                <div className="row">
                                    <span className="ico" aria-hidden="true">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 5h18v14H3zM3 6l9 7 9-7" /></svg>
                                    </span>
                                    <div style={{ flex: "1 1 240px" }}>
                                        <div style={{ fontWeight: 600 }}><Tlt id="team.detail.comms.email" /></div>
                                        <div className="meta">{agent.email}</div>
                                    </div>
                                    {agent.hasEmailPassword ? (
                                        <span className="b okb"><span className="d" /><Tlt id="team.detail.comms.connected" /></span>
                                    ) : (
                                        <span className="b action"><span className="d" /><Tlt id="team.detail.comms.passwordNeeded" /></span>
                                    )}
                                </div>
                                {editEmail && (
                                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                        <label className="lbl" htmlFor="c-pw"><Tlt id="team.hire.password" /></label>
                                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                            <input className="in" id="c-pw" type="password" autoComplete="off" value={password} placeholder={text("team.hire.passwordPlaceholder")} onChange={(event) => setPassword(event.target.value)} style={{ flex: "1 1 260px", fontFamily: '"JetBrains Mono", monospace', fontSize: 13 }} />
                                            <button className="btn ghost" type="button" onClick={() => { setEditEmail(false); setPassword(""); }}><Tlt id="team.cancel" /></button>
                                            <button className="btn primary" type="button" onClick={savePassword} disabled={!password || busy}><Tlt id="team.save" /></button>
                                        </div>
                                        <span className="help"><Tlt id="team.hire.passwordHelp" /></span>
                                    </div>
                                )}
                            </section>
                            <AgentChannels agent={agent} owner={owner} />
                            <section className="card" aria-labelledby="g-projects">
                                <div className="ch"><h2 id="g-projects" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.comms.projects" /></h2></div>
                                <span className="help"><Tlt id={isSecretary ? "team.detail.comms.projectsSecretary" : "team.detail.comms.projectsEmpty"} data={{ name: agent.name }} /></span>
                            </section>
                        </div>
                    )}

                    {tab === "memory" && (memory ? <AgentMemoryTab agentId={agent.id} name={agent.name} memory={memory} onChange={setMemory} /> : <Loading page />)}

                </div>
            </div>
            {confirming === "takeBack" && (
                <ConfirmDialog
                    label={<Tlt id="team.detail.comp.title" />}
                    title={<Tlt id="team.detail.comp.takeBackTitle" data={{ name: agent.name }} />}
                    body={<Tlt id="team.detail.comp.takeBackBody" data={{ name: agent.name }} />}
                    confirm={<Tlt id="team.detail.comp.takeBack" />}
                    onConfirm={takeBack}
                    onClose={() => setConfirming(undefined)}
                />
            )}
            {confirming === "deactivate" && (
                <ConfirmDialog
                    label={<Tlt id="team.detail.deactivateLabel" />}
                    title={<Tlt id="team.detail.deactivateTitle" data={{ name: agent.name }} />}
                    body={<Tlt id={working ? "team.detail.deactivateBodyWorking" : "team.detail.deactivateBody"} data={{ name: agent.name }} />}
                    confirm={<Tlt id="team.detail.deactivate" />}
                    onConfirm={deactivate}
                    onClose={() => setConfirming(undefined)}
                />
            )}
            {confirming === "delete" && (
                <ConfirmDialog
                    label={<Tlt id="team.detail.deleteLabel" />}
                    title={<Tlt id="team.detail.deleteTitle" data={{ name: agent.name }} />}
                    body={
                        <>
                            <Tlt id="team.detail.deleteBody" data={{ name: agent.name }} /> <Tlt id="team.detail.deleteApps" />
                        </>
                    }
                    confirm={<Tlt id="team.detail.delete" />}
                    onConfirm={remove}
                    onClose={() => setConfirming(undefined)}
                />
            )}
        </div>
    );
}
