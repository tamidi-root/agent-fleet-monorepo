import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { type ReactNode, useState } from "react";

import {
    isAgentInactive,
    KnowledgeKind,
    KNOWLEDGE_DETAIL_MAX,
    KNOWLEDGE_NAME_MAX,
    ProjectApi,
    type ProjectAgent,
    type AzureDevOpsChannelConfiguration,
    ChannelProvider,
    channelName,
    channelProviderOf,
    type ConnectorInfo,
    ConnectorStatus,
    type ChannelSettings,
    DEFAULT_BRANCH,
    type GitHubChannelConfiguration,
    type GoogleChatChannelConfiguration,
    type SlackChannelConfiguration,
    type ProjectDetail,
    Role,
    slugify,
} from "common";

import { notify } from "../helpers/notify";
import { type ConnectorView, type KnowledgeView, type ProjectView, sealConnectorSettings, sealKnowledge } from "../helpers/project-content";
import { cancelClick, initial, ProjectsDialog, skillText, Toggle } from "./projects-common";

const closeIcon = (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M6 6l12 12M18 6L6 18" />
    </svg>
);

const roleKey = (role: Role) => `projects.role.${role}`;

const footer = { display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 14, borderTop: "1px solid var(--line-100)" } as const;
const monoInput = { fontFamily: '"JetBrains Mono", monospace', fontSize: 13 } as const;
const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 } as const;
const toggleLabel = { color: "var(--ink-muted)", fontFamily: "Inter, sans-serif", fontSize: 13 } as const;

//-- Unassign with hand-over: a teammate of the same role takes the pending work.
export function UnassignDialog({ project, who, agents, onClose, onDone }: { project: ProjectView; who: ProjectAgent; agents: ProjectAgent[]; onClose: () => void; onDone: (detail: ProjectDetail) => void }) {
    const navigator = useNavigator();
    const [pickId, setPickId] = useState("");
    const [saving, setSaving] = useState(false);
    const candidates = agents.filter((agent) => agent.id !== who.id && agent.role === who.role && !isAgentInactive(agent.status));
    const missingFor = (agent: ProjectAgent) => who.skills.filter((skill) => !agent.skills.includes(skill));
    const picked = candidates.find((agent) => agent.id === pickId);
    const missing = picked ? missingFor(picked) : [];
    const role = getText(<Tlt id={roleKey(who.role)} />);

    const confirm = async () => {
        if (!picked || saving) return;
        setSaving(true);
        try {
            const detail = await getAPI(ProjectApi).unassignMember(project.id, { agentId: who.id, handOverTo: picked.id });
            if (detail) {
                notify({ message: getText(<Tlt id="projects.unassign.done" data={{ name: who.name, to: picked.name }} />), kind: "ok" });
                onDone(detail);
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="ua-h" width={560} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="projects.unassign.label" /></span>
                <h2 id="ua-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id="projects.unassign.title" data={{ name: who.name, project: project.name }} /></h2>
                <p className="help"><Tlt id="projects.unassign.help" data={{ name: who.name }} /></p>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "12px 14px", background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}>
                <span className="lbl"><Tlt id="projects.unassign.handedOver" /></span>
                <span className="help">{who.activity || <Tlt id="projects.unassign.noPending" />}</span>
                <span className="meta"><Tlt id="projects.unassign.skillsNeeded" data={{ skills: skillText(who.skills) || "—" }} /></span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <span className="lbl" id="ua-to"><Tlt id="projects.unassign.to" /></span>
                {candidates.length ? (
                    <div role="radiogroup" aria-labelledby="ua-to" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {candidates.map((agent) => {
                            const miss = missingFor(agent);
                            const on = agent.id === pickId;
                            return (
                                <label key={agent.id} className={`cand ${on ? "on" : ""}`}>
                                    <input type="radio" name="cand" checked={on} onChange={() => setPickId(agent.id)} style={{ position: "absolute", opacity: 0, width: 1, height: 1 }} />
                                    <span className="mk2" />
                                    <span className="av" style={{ width: 28, height: 28, fontSize: 11 }}>{initial(agent.name)}</span>
                                    <span style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                                        <span style={{ fontWeight: 600 }}>
                                            {agent.name}{" "}
                                            <span className="meta">
                                                {agent.projects.length ? <Tlt id="projects.unassign.on" data={{ projects: agent.projects.map((item) => item.name).join(", ") }} /> : <Tlt id="projects.unassign.available" />}
                                            </span>
                                        </span>
                                        <span className="meta">{skillText(agent.skills)}</span>
                                    </span>
                                    <span className={`b ${miss.length ? "act" : "okb"}`}>
                                        <span className="d" />
                                        {miss.length ? <Tlt id="projects.unassign.missing" data={{ count: String(miss.length) }} /> : <Tlt id="projects.unassign.covers" />}
                                    </span>
                                </label>
                            );
                        })}
                    </div>
                ) : (
                    <div className="help" style={{ padding: "12px 14px", background: "var(--bg-100)", border: "1px dashed var(--line-200)", borderRadius: 4 }}>
                        <Tlt id="projects.unassign.none" data={{ role }} />{" "}
                        <a href={`/team/hire?role=${who.role}`} onClick={cancelClick(() => navigator.navigate(`/team/hire?role=${who.role}`))}><Tlt id="projects.unassign.hire" /></a>{" "}
                        <Tlt id="projects.unassign.first" />
                    </div>
                )}
            </div>
            {picked && missing.length > 0 && (
                <div role="alert" style={{ display: "flex", gap: 12, padding: "12px 14px", background: "var(--amber-tint)", borderRadius: 4, color: "var(--amber)", fontSize: 13, lineHeight: "20px" }}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" style={{ flex: "none", marginTop: 1 }}><path d="M12 3l10 18H2zM12 10v5M12 18v1" /></svg>
                    <span><Tlt id={missing.length > 1 ? "projects.unassign.warnMany" : "projects.unassign.warnOne"} data={{ to: picked.name, skills: missing.join(", "), name: who.name }} /></span>
                </div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 4, borderTop: "1px solid var(--line-100)" }}>
                <button className="btn ghost" type="button" onClick={onClose} style={{ height: 36, marginTop: 14 }}><Tlt id="projects.cancel" /></button>
                <button className={`btn ${!picked ? "secondary" : missing.length ? "danger" : "primary"}`} type="button" onClick={confirm} aria-disabled={!picked || saving} style={{ height: 36, marginTop: 14 }}>
                    <Tlt id={!picked ? "projects.unassign.pick" : missing.length ? "projects.unassign.anyway" : "projects.unassign.confirm"} />
                </button>
            </div>
        </ProjectsDialog>
    );
}

//-- Add PM (only while the project has none) and engineers who are not on it yet.
export function AddMemberDialog({ project, agents, onClose, onDone }: { project: ProjectView; agents: ProjectAgent[]; onClose: () => void; onDone: (detail: ProjectDetail) => void }) {
    const navigator = useNavigator();
    const [ids, setIds] = useState<string[]>([]);
    const [saving, setSaving] = useState(false);
    const onProject = (agent: ProjectAgent) => agent.projects.some((item) => item.id === project.id);
    //-- a deactivated agent joins no new project
    const pms = project.pm ? [] : agents.filter((agent) => agent.role === Role.PROJECT_MANAGER && !onProject(agent) && !isAgentInactive(agent.status));
    const engineers = agents.filter((agent) => agent.role === Role.ENGINEER && !onProject(agent) && !isAgentInactive(agent.status));
    const pickedPm = ids.find((id) => pms.some((agent) => agent.id === id));

    const toggle = (agent: ProjectAgent) =>
        setIds((current) => {
            if (current.includes(agent.id)) return current.filter((id) => id !== agent.id);
            //-- one PM per project
            return agent.role === Role.PROJECT_MANAGER ? [...current.filter((id) => id !== pickedPm), agent.id] : [...current, agent.id];
        });

    const add = async () => {
        if (!ids.length || saving) return;
        setSaving(true);
        try {
            const detail = await getAPI(ProjectApi).addMembers(project.id, { agentIds: ids });
            if (detail) onDone(detail);
        } finally {
            setSaving(false);
        }
    };

    const picker = (agent: ProjectAgent) => {
        const on = ids.includes(agent.id);
        const elsewhere = agent.projects.filter((item) => item.id !== project.id).map((item) => item.name);
        return (
            <button key={agent.id} type="button" aria-pressed={on} className={`pick ${on ? "on" : ""}`} onClick={() => toggle(agent)}>
                <span className="av">{initial(agent.name)}</span>
                {agent.name}
                <span className="meta">
                    {skillText(agent.skills)}
                    {elsewhere.length > 0 && <> · <Tlt id="projects.new.onProject" data={{ id: elsewhere.join(", ") }} /></>}
                </span>
            </button>
        );
    };

    return (
        <ProjectsDialog labelledBy="am-h" width={640} onClose={onClose}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl"><Tlt id="projects.detail.team" /></span>
                    <h2 id="am-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id="projects.members.title" data={{ project: project.name }} /></h2>
                </div>
                <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>{closeIcon}</button>
            </div>
            {pms.length > 0 && (
                <div className="f">
                    <span className="lbl"><Tlt id="projects.new.pm" /></span>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{pms.map(picker)}</div>
                </div>
            )}
            {engineers.length > 0 && (
                <div className="f">
                    <span className="lbl"><Tlt id="projects.new.engineers" /></span>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{engineers.map(picker)}</div>
                    <span className="meta"><Tlt id="projects.new.oneProject" /></span>
                </div>
            )}
            {!pms.length && !engineers.length && (
                <div className="help" style={{ padding: "12px 14px", background: "var(--bg-100)", border: "1px dashed var(--line-200)", borderRadius: 4 }}>
                    <Tlt id="projects.members.none" />{" "}
                    <a href="/team/hire" onClick={cancelClick(() => navigator.navigate("/team/hire"))}><Tlt id="projects.new.hire" /></a>
                </div>
            )}
            <div style={footer}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="projects.cancel" /></button>
                <button className="btn primary" type="button" onClick={add} disabled={!ids.length || saving}><Tlt id="projects.members.add" /></button>
            </div>
        </ProjectsDialog>
    );
}

const KINDS = [KnowledgeKind.GUIDELINE, KnowledgeKind.ASSET, KnowledgeKind.REFERENCE] as const;

export function KnowledgeDialog({ project, item, onClose, onDone }: { project: ProjectView; item?: KnowledgeView; onClose: () => void; onDone: (detail: ProjectDetail) => void }) {
    const [kind, setKind] = useState<KnowledgeKind>(item?.kind || KnowledgeKind.GUIDELINE);
    const [name, setName] = useState(item?.name || "");
    const [detail, setDetail] = useState(item?.detail || "");
    const [saving, setSaving] = useState(false);

    const save = async () => {
        if (!name.trim() || saving) return;
        setSaving(true);
        try {
            const body = { kind, content: await sealKnowledge(project.id, kind, { name, detail }) };
            const updated = item ? await getAPI(ProjectApi).updateKnowledge(project.id, item.id, body) : await getAPI(ProjectApi).addKnowledge(project.id, body);
            if (updated) onDone(updated);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="kn-h" width={560} onClose={onClose}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl"><Tlt id="projects.knowledge.label" /></span>
                    <h2 id="kn-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id={item ? "projects.knowledge.editTitle" : "projects.knowledge.addTitle"} data={{ project: project.name }} /></h2>
                </div>
                <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>{closeIcon}</button>
            </div>
            <div role="radiogroup" aria-label={getText(<Tlt id="projects.knowledge.kind" />)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {KINDS.map((value) => (
                    <button key={value} className={`chip ${value === kind ? "on" : ""}`} type="button" role="radio" aria-checked={value === kind} onClick={() => setKind(value)}>
                        <Tlt id={`projects.knowledge.kinds.${value}`} />
                    </button>
                ))}
            </div>
            <div className="f">
                <label className="lbl" htmlFor="kn-n"><Tlt id="projects.knowledge.name" /></label>
                <input className="fin" id="kn-n" value={name} maxLength={KNOWLEDGE_NAME_MAX} autoFocus onChange={(event) => setName(event.target.value)} placeholder={getText(<Tlt id="projects.knowledge.namePlaceholder" />)} />
            </div>
            <div className="f">
                <label className="lbl" htmlFor="kn-d"><Tlt id="projects.knowledge.detail" /></label>
                <textarea className="fin" id="kn-d" value={detail} maxLength={KNOWLEDGE_DETAIL_MAX} onChange={(event) => setDetail(event.target.value)} placeholder={getText(<Tlt id="projects.knowledge.detailPlaceholder" />)} style={{ height: 96, padding: "10px 12px", resize: "vertical", lineHeight: "22px" }} />
            </div>
            <div style={footer}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="projects.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!name.trim() || saving}><Tlt id={item ? "projects.save" : "projects.knowledge.add"} /></button>
            </div>
        </ProjectsDialog>
    );
}

//-- Assign a company connector to the project, with the project's settings for it (its channel, repository or notes),
//-- sealed here. Connectors themselves are added under Connectors.
export function ConnectorDialog({ project, item, connectors, onClose, onDone }: { project: ProjectView; item?: ConnectorView; connectors: ConnectorInfo[]; onClose: () => void; onDone: (detail: ProjectDetail) => void }) {
    const available = connectors.filter((connector) => connector.status !== ConnectorStatus.REMOVED && !project.connectors.some((used) => used.connectorId === connector.id));
    const [connectorId, setConnectorId] = useState(item?.connectorId || available[0]?.id);
    const chosen = item ? { id: item.connectorId, ref: item.connectorRef, kind: item.kind, name: item.name } : available.find((connector) => connector.id === connectorId);
    const existing = item?.settings?.channel;
    const [slack, setSlack] = useState<SlackChannelConfiguration>(existing?.channelType === ChannelProvider.SLACK ? existing.channelConfiguration : { channel: "", createIfMissing: true, inviteAgents: true });
    const [chat, setChat] = useState<GoogleChatChannelConfiguration>(existing?.channelType === ChannelProvider.GOOGLE_CHAT ? existing.channelConfiguration : { spaceName: "", createIfMissing: true, inviteAgents: true });
    const [github, setGithub] = useState<GitHubChannelConfiguration>(existing?.channelType === ChannelProvider.GITHUB ? existing.channelConfiguration : { repository: "", branch: DEFAULT_BRANCH, createIfMissing: false, requireReview: true });
    const [azure, setAzure] = useState<AzureDevOpsChannelConfiguration>(existing?.channelType === ChannelProvider.AZURE_DEVOPS ? existing.channelConfiguration : { repository: "", syncWorkItems: true });
    const [notes, setNotes] = useState(item?.settings?.notes || "");
    const [saving, setSaving] = useState(false);

    const provider = chosen && channelProviderOf(chosen.kind);
    const channel = ((): ChannelSettings | undefined => {
        switch (provider) {
            case ChannelProvider.SLACK:
                return { channelType: provider, channelConfiguration: slack };
            case ChannelProvider.GOOGLE_CHAT:
                return { channelType: provider, channelConfiguration: chat };
            case ChannelProvider.GITHUB:
                return { channelType: provider, channelConfiguration: github };
            case ChannelProvider.AZURE_DEVOPS:
                return { channelType: provider, channelConfiguration: azure };
            default:
                return undefined;
        }
    })();
    const ready = !!chosen && (!channel || !!channelName(channel).trim());

    const field = (id: string, label: string, value: string | undefined, onChange: (value: string) => void, placeholder?: string) => (
        <div className="f">
            <label className="lbl" htmlFor={id}><Tlt id={`projects.channel.field.${label}`} /></label>
            <input className="fin" id={id} value={value || ""} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} autoComplete="off" style={monoInput} />
        </div>
    );

    const toggle = (id: string, label: string, checked: boolean, onChange: (value: boolean) => void) => (
        <div className="kv">
            <span id={id} style={toggleLabel}><Tlt id={`projects.channel.toggle.${label}`} /></span>
            <Toggle checked={checked} onChange={onChange} labelledBy={id} />
        </div>
    );

    const save = async () => {
        if (!ready || !chosen || saving) return;
        setSaving(true);
        try {
            const api = getAPI(ProjectApi);
            //-- sealed for the company key here; key sync adds the project's agents allowed to use the connector
            const settings = await sealConnectorSettings(project.id, chosen.ref, chosen.kind, channel ? { channel } : { notes: notes.trim() });
            const detail = item ? await api.updateConnector(project.id, item.id, { settings }) : await api.addConnector(project.id, { connectorId: chosen.id, settings });
            if (detail) onDone(detail);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="ac-h" width={640} onClose={onClose}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl"><Tlt id="projects.settings.connectors" /></span>
                    <h2 id="ac-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                        {item ? <Tlt id="projects.connector.editTitle" data={{ name: item.name, project: project.name }} /> : <Tlt id="projects.connector.addTitle" data={{ project: project.name }} />}
                    </h2>
                    <p className="help"><Tlt id="projects.connector.help" /></p>
                </div>
                <button className="btn ghost" type="button" aria-label={getText(<Tlt id="projects.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>{closeIcon}</button>
            </div>
            {!item && !available.length && <p className="meta" style={{ margin: 0 }}><Tlt id="projects.connector.none" /></p>}
            {!item && available.length > 0 && (
                <div role="radiogroup" aria-label={getText(<Tlt id="projects.connector.pick" />)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {available.map((connector) => (
                        <button key={connector.id} className={`chip ${connector.id === connectorId ? "on" : ""}`} type="button" role="radio" aria-checked={connector.id === connectorId} onClick={() => setConnectorId(connector.id)}>
                            {connector.name} <span className="meta">· <Tlt id={`connectors.kind.${connector.kind}`} /></span>
                        </button>
                    ))}
                </div>
            )}
            {provider === ChannelProvider.SLACK && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {field("sc", "channel", slack.channel, (value) => setSlack({ ...slack, channel: value }), `#${slugify(project.name)}-dev`)}
                    {toggle("sk1", "createChannel", slack.createIfMissing, (createIfMissing) => setSlack({ ...slack, createIfMissing }))}
                    {toggle("sk2", "inviteAgents", slack.inviteAgents, (inviteAgents) => setSlack({ ...slack, inviteAgents }))}
                </div>
            )}
            {provider === ChannelProvider.GOOGLE_CHAT && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div style={grid}>
                        {field("gs", "spaceName", chat.spaceName, (spaceName) => setChat({ ...chat, spaceName }), `${project.name} engineering`)}
                        {field("gu", "spaceLink", chat.spaceLink, (spaceLink) => setChat({ ...chat, spaceLink }), "https://chat.google.com/room/…")}
                    </div>
                    {toggle("gc1", "createSpace", chat.createIfMissing, (createIfMissing) => setChat({ ...chat, createIfMissing }))}
                    {toggle("gc2", "addAgents", chat.inviteAgents, (inviteAgents) => setChat({ ...chat, inviteAgents }))}
                </div>
            )}
            {provider === ChannelProvider.GITHUB && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div style={grid}>
                        {field("gr", "repository", github.repository, (repository) => setGithub({ ...github, repository }), `yourcompany/${slugify(project.name)}`)}
                        {field("gb", "branch", github.branch, (branch) => setGithub({ ...github, branch }), DEFAULT_BRANCH)}
                    </div>
                    {toggle("gh1", "createRepo", github.createIfMissing, (createIfMissing) => setGithub({ ...github, createIfMissing }))}
                    {toggle("gh2", "requireReview", github.requireReview, (requireReview) => setGithub({ ...github, requireReview }))}
                </div>
            )}
            {provider === ChannelProvider.AZURE_DEVOPS && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div style={grid}>
                        {field("ap", "project", azure.project, (value) => setAzure({ ...azure, project: value }), project.name)}
                        {field("ar", "repository", azure.repository, (repository) => setAzure({ ...azure, repository }), `${slugify(project.name)}-api`)}
                    </div>
                    {toggle("az1", "syncWorkItems", azure.syncWorkItems, (syncWorkItems) => setAzure({ ...azure, syncWorkItems }))}
                </div>
            )}
            {chosen && !provider && (
                <div className="f">
                    <label className="lbl" htmlFor="cn-notes"><Tlt id="projects.connector.notes" /></label>
                    <textarea className="fin" id="cn-notes" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder={getText(<Tlt id="projects.connector.notesPlaceholder" />)} style={{ height: 88, padding: "10px 12px", resize: "vertical" }} />
                </div>
            )}
            <div style={footer}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="projects.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!ready || saving}><Tlt id={item ? "projects.save" : "projects.connector.assign"} /></button>
            </div>
        </ProjectsDialog>
    );
}

//-- Small confirm for removing a record or pausing the project.
export function ConfirmDialog({ label, title, body, confirm, onConfirm, onClose }: { label: ReactNode; title: ReactNode; body: ReactNode; confirm: ReactNode; onConfirm: () => Promise<unknown>; onClose: () => void }) {
    const [saving, setSaving] = useState(false);

    const run = async () => {
        if (saving) return;
        setSaving(true);
        try {
            await onConfirm();
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="cf-h" width={460} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl">{label}</span>
                <h2 id="cf-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500, overflowWrap: "anywhere" }}>{title}</h2>
                <p className="help">{body}</p>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, borderTop: "1px solid var(--line-100)" }}>
                <button className="btn ghost" type="button" onClick={onClose} style={{ height: 36, marginTop: 14 }}><Tlt id="projects.cancel" /></button>
                <button className="btn danger" type="button" onClick={run} disabled={saving} autoFocus style={{ height: 36, marginTop: 14 }}>{confirm}</button>
            </div>
        </ProjectsDialog>
    );
}
