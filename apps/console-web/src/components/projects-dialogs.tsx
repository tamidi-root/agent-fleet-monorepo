import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { type ReactNode, useEffect, useState } from "react";
import { Fields, Icon } from "ui";

import {
    catalogEntry,
    type ConnectorPicks,
    isAgentInactive,
    ProjectApi,
    type ProjectAgent,
    type ConnectorInfo,
    ConnectorKind,
    ConnectorStatus,
    type ProjectDetail,
    Role,
} from "common";

import { findSecretary } from "../helpers/connector-sign-in";
import { notify } from "../helpers/notify";
import { type ConnectorView, type ProjectView, sealConnectorSettings } from "../helpers/project-content";
import { ConnectorIcon } from "./connector-icon";
import { ConnectorPicker } from "./connector-picker";
import { cancelClick, MemberAvatar, ProjectsDialog, SkillCount, skillText } from "./projects-common";

const closeIcon = <Icon name="close" size={16} />;

const roleKey = (role: Role) => `projects.role.${role}`;

const footer = { display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 14, borderTop: "1px solid var(--line-100)" } as const;
const monoInput = { fontFamily: '"JetBrains Mono", monospace', fontSize: 13 } as const;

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
                    <Fields busy={saving}>
                        <div role="radiogroup" aria-labelledby="ua-to" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            {candidates.map((agent) => {
                                const miss = missingFor(agent);
                                const on = agent.id === pickId;
                                return (
                                    <label key={agent.id} className={`cand ${on ? "on" : ""}`}>
                                        <input type="radio" name="cand" checked={on} onChange={() => setPickId(agent.id)} style={{ position: "absolute", opacity: 0, width: 1, height: 1 }} />
                                        <span className="mk2" />
                                        <MemberAvatar agent={agent} style={{ width: 28, height: 28, fontSize: 11 }} />
                                        <span style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                                            <span style={{ fontWeight: 600 }}>
                                                {agent.name}{" "}
                                                <span className="meta">
                                                    {agent.projects.length ? <Tlt id="projects.unassign.on" data={{ projects: agent.projects.map((item) => item.name).join(", ") }} /> : <Tlt id="projects.unassign.available" />}
                                                </span>
                                            </span>
                                            <span className="meta"><SkillCount skills={agent.skills} /></span>
                                        </span>
                                        <span className={`b ${miss.length ? "act" : "okb"}`}>
                                            <span className="d" />
                                            {miss.length ? <Tlt id="projects.unassign.missing" data={{ count: String(miss.length) }} /> : <Tlt id="projects.unassign.covers" />}
                                        </span>
                                    </label>
                                );
                            })}
                        </div>
                    </Fields>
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
                    <span style={{ display: "flex", marginTop: 1 }}><Icon name="warning" size={18} /></span>
                    <span><Tlt id={missing.length > 1 ? "projects.unassign.warnMany" : "projects.unassign.warnOne"} data={{ to: picked.name, skills: missing.join(", "), name: who.name }} /></span>
                </div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 4, borderTop: "1px solid var(--line-100)" }}>
                <button className="btn ghost" type="button" onClick={onClose} style={{ height: 36, marginTop: 14 }}><Tlt id="projects.cancel" /></button>
                <button className={`btn ${!picked ? "secondary" : missing.length ? "danger" : "primary"}`} type="button" onClick={confirm} aria-disabled={!picked || saving} aria-busy={saving} style={{ height: 36, marginTop: 14 }}>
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
                <MemberAvatar agent={agent} />
                {agent.name}
                <span className="meta">
                    <SkillCount skills={agent.skills} />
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
            <Fields busy={saving}>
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
                    </div>
                )}
            </Fields>
            {!pms.length && !engineers.length && (
                <div className="help" style={{ padding: "12px 14px", background: "var(--bg-100)", border: "1px dashed var(--line-200)", borderRadius: 4 }}>
                    <Tlt id="projects.members.none" />{" "}
                    <a href="/team/hire" onClick={cancelClick(() => navigator.navigate("/team/hire"))}><Tlt id="projects.new.hire" /></a>
                </div>
            )}
            <div style={footer}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="projects.cancel" /></button>
                <button className="btn primary" type="button" onClick={add} disabled={!ids.length || saving} aria-busy={saving}><Tlt id="projects.members.add" /></button>
            </div>
        </ProjectsDialog>
    );
}

//-- Assign a company connector to the project, with the project's settings for it (what it picks from the source, or
//-- notes), sealed here. Connectors themselves are added under Connectors.
export function ConnectorDialog({ project, item, connectors, onClose, onDone }: { project: ProjectView; item?: ConnectorView; connectors: ConnectorInfo[]; onClose: () => void; onDone: (detail: ProjectDetail) => void }) {
    //-- an inbox is given to agents on their Communication tab, not to a project
    const available = connectors.filter((connector) => connector.status !== ConnectorStatus.REMOVED && connector.kind !== ConnectorKind.IMAP && connector.kind !== ConnectorKind.GOOGLE_CHAT_READ && !project.connectors.some((used) => used.connectorId === connector.id));
    const [connectorId, setConnectorId] = useState(item?.connectorId);
    const chosen = item ? { id: item.connectorId, ref: item.connectorRef, kind: item.kind, name: item.name } : available.find((connector) => connector.id === connectorId);
    const [notes, setNotes] = useState(item?.settings?.notes || "");
    const [picks, setPicks] = useState<ConnectorPicks>(item?.settings?.picks || {});
    const [secretaryId, setSecretaryId] = useState<string>();
    const [saving, setSaving] = useState(false);
    const info = connectors.find((connector) => connector.id === chosen?.id);
    const pickers = (info && catalogEntry(info.catalogId)?.pickers) || [];

    useEffect(() => {
        void (async () => setSecretaryId((await findSecretary())?.id))();
    }, []);

    const ready = !!chosen;

    const save = async () => {
        if (!ready || !chosen || saving) return;
        setSaving(true);
        try {
            const api = getAPI(ProjectApi);
            //-- sealed for the company key here; key sync adds the project's agents allowed to use the connector
            const picked = Object.fromEntries(pickers.map((picker) => [picker.key, picks[picker.key] || []]));
            const settings = await sealConnectorSettings(project.id, chosen.ref, { ...(pickers.length ? { picks: picked } : notes.trim() && { notes: notes.trim() }) });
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
            <Fields busy={saving}>
                {!item && available.length > 0 && (
                    <div role="radiogroup" aria-label={getText(<Tlt id="projects.connector.pick" />)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {available.map((connector) => (
                            <button
                                key={connector.id}
                                className={`chip ${connector.id === connectorId ? "on" : ""}`}
                                style={{ gap: 8 }}
                                type="button"
                                role="radio"
                                aria-checked={connector.id === connectorId}
                                onClick={() => {
                                    setConnectorId(connector.id);
                                    setPicks({});
                                }}>
                                <ConnectorIcon kind={connector.kind} size={16} />
                                <span>{connector.name}</span>
                                <span className="meta">· <Tlt id={`connectors.kind.${connector.kind}`} /></span>
                            </button>
                        ))}
                    </div>
                )}
                {info &&
                    pickers.map((picker) => (
                        <ConnectorPicker key={`${info.id}-${picker.key}`} connector={info} picker={picker} secretaryId={secretaryId} picked={picks[picker.key] || []} onChange={(picked) => setPicks({ ...picks, [picker.key]: picked })} />
                    ))}
                {chosen && !pickers.length && (
                    <div className="f">
                        <label className="lbl" htmlFor="cn-notes"><Tlt id="projects.connector.notes" /></label>
                        <textarea className="fin" id="cn-notes" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder={getText(<Tlt id="projects.connector.notesPlaceholder" />)} style={{ height: 88, padding: "10px 12px", resize: "vertical" }} />
                    </div>
                )}
            </Fields>
            <div style={footer}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="projects.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!ready || saving} aria-busy={saving}><Tlt id={item ? "projects.save" : "projects.connector.assign"} /></button>
            </div>
        </ProjectsDialog>
    );
}

//-- Small confirm for removing a record or pausing the project.
//-- `typeToConfirm`: the confirm button waits until this exact text is typed (e.g. the name of what is deleted)
export function ConfirmDialog({
    label,
    title,
    body,
    confirm,
    typeToConfirm,
    onConfirm,
    onClose,
}: {
    label: ReactNode;
    title: ReactNode;
    body: ReactNode;
    confirm: ReactNode;
    typeToConfirm?: string;
    onConfirm: () => Promise<unknown>;
    onClose: () => void;
}) {
    const [saving, setSaving] = useState(false);
    const [typed, setTyped] = useState("");
    const ready = !typeToConfirm || typed.trim() === typeToConfirm;

    const run = async () => {
        if (saving || !ready) return;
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
            {typeToConfirm && (
                <Fields busy={saving}>
                    <div className="f">
                        <label className="lbl" htmlFor="cf-type"><Tlt id="projects.confirm.type" data={{ name: typeToConfirm }} /></label>
                        <input className="fin" id="cf-type" value={typed} onChange={(event) => setTyped(event.target.value)} onKeyDown={(event) => event.key === "Enter" && run()} autoComplete="off" autoFocus style={monoInput} />
                    </div>
                </Fields>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, borderTop: "1px solid var(--line-100)" }}>
                <button className="btn ghost" type="button" onClick={onClose} style={{ height: 36, marginTop: 14 }}><Tlt id="projects.cancel" /></button>
                <button className="btn danger" type="button" onClick={run} disabled={saving || !ready} aria-busy={saving} autoFocus={!typeToConfirm} style={{ height: 36, marginTop: 14 }}>{confirm}</button>
            </div>
        </ProjectsDialog>
    );
}
