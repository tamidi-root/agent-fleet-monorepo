import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { AdminApi, type AdminSkillCatalog, Role, SKILL_DESCRIPTION_MAX, slugify } from "common";

import { AdminDialog, Agents, PanelEdit, useGo } from "../components/admin-ui";
import { notify } from "../helpers/notify";

import "./admin-skills.css";

const TABS = ["catalog", "defaults"] as const;
const ROLES = [Role.SECRETARY, Role.PROJECT_MANAGER, Role.ENGINEER];

//-- per role, each skill is required (locked), default (offered, pre-selected), available (offered) or off (not
//-- offered); in edit mode each cell is a dropdown
type RoleSkills = { skillIds: string[]; requiredSkillIds: string[]; availableSkillIds: string[] };
type Defaults = Record<Role, RoleSkills>;
type CellState = "off" | "available" | "default" | "required";

const toDefaults = (catalog: AdminSkillCatalog): Defaults =>
    Object.fromEntries(
        ROLES.map((role) => {
            const entry = catalog.roleDefaults.find((item) => item.role === role);
            return [role, { skillIds: entry?.skillIds || [], requiredSkillIds: entry?.requiredSkillIds || [], availableSkillIds: entry?.availableSkillIds || [] }];
        }),
    ) as Defaults;

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((value) => b.includes(value));
const sameRole = (a: RoleSkills, b: RoleSkills) =>
    sameSet(a.skillIds, b.skillIds) && sameSet(a.requiredSkillIds, b.requiredSkillIds) && sameSet(a.availableSkillIds, b.availableSkillIds);

const stateOf = (entry: RoleSkills, skillId: string): CellState =>
    entry.requiredSkillIds.includes(skillId)
        ? "required"
        : entry.skillIds.includes(skillId)
          ? "default"
          : entry.availableSkillIds.includes(skillId)
            ? "available"
            : "off";

const STATES: CellState[] = ["required", "default", "available", "off"];

const toggled = (list: string[], skillId: string, on: boolean) => (on ? [...list.filter((id) => id !== skillId), skillId] : list.filter((id) => id !== skillId));

const withState = (entry: RoleSkills, skillId: string, state: CellState): RoleSkills => ({
    skillIds: toggled(entry.skillIds, skillId, state === "default"),
    requiredSkillIds: toggled(entry.requiredSkillIds, skillId, state === "required"),
    availableSkillIds: toggled(entry.availableSkillIds, skillId, state === "available"),
});

export default function AdminSkillsPage() {
    const navigator = useNavigator();
    const tab = navigator.getQueries().tab === "defaults" ? "defaults" : "catalog";
    const [catalog, setCatalog] = useState<AdminSkillCatalog>();
    const [defaults, setDefaults] = useState<Defaults>();
    const [editingDefaults, setEditingDefaults] = useState(false);
    const [creating, setCreating] = useState(false);
    const [busy, setBusy] = useState(false);

    const load = async () => {
        const result = await getAPI(AdminApi).getSkillCatalog();
        if (result) {
            setCatalog(result);
            setDefaults(toDefaults(result));
        }
    };

    useEffect(() => {
        load();
    }, []);

    const saved = catalog && toDefaults(catalog);
    const changed = saved && defaults ? ROLES.filter((role) => !sameRole(saved[role], defaults[role])) : [];

    const saveDefaults = async () => {
        if (!defaults) return;
        if (!changed.length) {
            setEditingDefaults(false);
            return;
        }
        setBusy(true);
        try {
            const result = await getAPI(AdminApi).saveRoleDefaults({ roles: ROLES.map((role) => ({ role, ...defaults[role] })) });
            if (result) {
                setCatalog(result);
                setDefaults(toDefaults(result));
                setEditingDefaults(false);
                notify({ message: getText(<Tlt id="admin.skills.defaultsSaved" />), kind: "ok" });
            }
        } finally {
            setBusy(false);
        }
    };

    const cancelDefaults = () => {
        catalog && setDefaults(toDefaults(catalog));
        setEditingDefaults(false);
    };

    return (
        <div className="pg-admin-skills af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="admin.label" /></span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="admin.skills.title" /></h1>
                <p style={{ margin: 0, color: "var(--ink-muted)", maxWidth: 680 }}><Tlt id="admin.skills.body" /></p>
            </div>

            <div role="tablist" aria-label="Skills" style={{ display: "flex", borderBottom: "1px solid var(--line-100)", marginBottom: -4 }}>
                {TABS.map((key) => (
                    <button
                        key={key}
                        type="button"
                        role="tab"
                        className={`tab ${key === tab ? "sel" : ""}`}
                        aria-selected={key === tab}
                        onClick={() => navigator.navigate(key === "defaults" ? "/skills?tab=defaults" : "/skills", { replace: true })}>
                        <Tlt id={`admin.skills.tab.${key}`} />
                    </button>
                ))}
            </div>

            {catalog && tab === "catalog" && (
                <CatalogTab catalog={catalog} onCreate={() => setCreating(true)} />
            )}

            {catalog && defaults && tab === "defaults" && (
                <section className="panel" aria-labelledby="roles-h">
                    <div className="ph">
                        <div style={{ flex: "1 1 360px", minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                            <h2 id="roles-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.defaults.title" /></h2>
                            <span style={{ fontSize: 13, color: "var(--ink-muted)" }}><Tlt id="admin.defaults.body" /></span>
                        </div>
                        {/* room for Cancel + Save in both modes, so the card doesn't change height */}
                        <div style={{ flex: "none", minWidth: 140, display: "flex", justifyContent: "flex-end" }}>
                            <PanelEdit editing={editingDefaults} busy={busy} onEdit={() => setEditingDefaults(true)} onCancel={cancelDefaults} onSave={saveDefaults} />
                        </div>
                    </div>
                    <div style={{ overflowX: "auto" }}>
                        <table style={{ minWidth: 720 }}>
                            <thead>
                                <tr>
                                    <th scope="col" style={{ width: "30%" }}><Tlt id="admin.skills.col.skill" /></th>
                                    {ROLES.map((role) => (
                                        <th key={role} scope="col">
                                            <div style={{ display: "flex", flexDirection: "column", gap: 6, textTransform: "none", letterSpacing: 0 }}>
                                                <span className="mono" style={{ fontSize: 13, color: "var(--ink)" }}><Tlt id={`admin.role.${role}`} /></span>
                                                <span className="perm"><Tlt id={`admin.defaults.perms.${role}`} /></span>
                                            </div>
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {catalog.skills
                                    .filter((skill) => !!skill.currentVersion)
                                    .map((skill) => (
                                        <tr key={skill.skillId}>
                                            <td><span className="mono" style={{ fontSize: 12 }}>{skill.skillId}</span></td>
                                            {ROLES.map((role) => {
                                                const state = stateOf(defaults[role], skill.skillId);
                                                const className = `cell ${state === "required" ? "req" : state === "default" ? "def" : state === "available" ? "avl" : ""}`;
                                                const label = getText(
                                                    <Tlt
                                                        id="admin.defaults.cellLabel"
                                                        data={{
                                                            skill: skill.skillId,
                                                            role: getText(<Tlt id={`admin.role.${role}`} />),
                                                            state: getText(<Tlt id={`admin.defaults.${state}`} />).toLowerCase(),
                                                        }}
                                                    />,
                                                );
                                                return (
                                                    <td key={role}>
                                                        {editingDefaults ? (
                                                            <select
                                                                className={className}
                                                                aria-label={getText(<Tlt id="admin.defaults.cellPick" data={{ skill: skill.skillId, role: getText(<Tlt id={`admin.role.${role}`} />) }} />)}
                                                                value={state}
                                                                onChange={(event) => setDefaults({ ...defaults, [role]: withState(defaults[role], skill.skillId, event.target.value as CellState) })}>
                                                                {STATES.map((option) => (
                                                                    <option key={option} value={option}>
                                                                        {getText(<Tlt id={`admin.defaults.${option}`} />)}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        ) : (
                                                            <span className={className} aria-label={label}>
                                                                <Tlt id={`admin.defaults.${state}`} />
                                                            </span>
                                                        )}
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                    ))}
                            </tbody>
                        </table>
                    </div>
                    <span className="meta"><Tlt id="admin.defaults.foot" /></span>
                </section>
            )}

            {creating && catalog && <NewSkillDialog catalog={catalog} onClose={() => setCreating(false)} />}
        </div>
    );
}

function CatalogTab({ catalog, onCreate }: { catalog: AdminSkillCatalog; onCreate: () => void }) {
    const go = useGo();

    return (
        <section className="panel" aria-labelledby="sk-h">
            <div className="ph">
                <h2 id="sk-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.skills.catalog" data={{ count: String(catalog.skills.length) }} /></h2>
                <button className="btn secondary" type="button" style={{ height: 32 }} onClick={onCreate}><Tlt id="admin.skills.new" /></button>
            </div>
            <div style={{ overflowX: "auto" }}>
                <table style={{ minWidth: 760 }}>
                    <thead>
                        <tr>
                            <th scope="col"><Tlt id="admin.skills.col.skill" /></th>
                            <th scope="col"><Tlt id="admin.skills.col.current" /></th>
                            <th scope="col"><Tlt id="admin.skills.col.older" /></th>
                            <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.skills.col.using" /></th>
                        </tr>
                    </thead>
                    <tbody>
                        {catalog.skills.map((skill) => {
                            const href = `/skills/${skill.skillId}`;
                            return (
                                <tr key={skill.skillId}>
                                    <td><a className="mono" href={href} onClick={go(href)} style={{ fontSize: 12, color: "var(--ink)" }}>{skill.skillId}</a></td>
                                    <td className="meta">{skill.currentVersion ? `v${skill.currentVersion}` : <Tlt id="admin.skills.draftOnly" data={{ n: String(skill.draftVersion ?? 1) }} />}</td>
                                    <td>
                                        <span className="mono" style={{ fontSize: 12, color: skill.agentsOnOlder ? "var(--amber)" : "var(--ink-faint)" }}>
                                            {skill.agentsOnOlder ? <Agents count={skill.agentsOnOlder} /> : "—"}
                                        </span>
                                    </td>
                                    <td className="num">{skill.agents}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            {!catalog.skills.length && <p className="meta" style={{ margin: 0 }}><Tlt id="admin.skills.empty" /></p>}
            <span className="meta"><Tlt id="admin.skills.foot" /></span>
        </section>
    );
}

//-- a new catalog skill, laid out like the console's Add a skill: v1 starts as a draft and opens in the version editor
function NewSkillDialog({ catalog, onClose }: { catalog: AdminSkillCatalog; onClose: () => void }) {
    const navigator = useNavigator();
    const [name, setName] = useState("");
    const [skillId, setSkillId] = useState("");
    const [idTouched, setIdTouched] = useState(false);
    const [description, setDescription] = useState("");
    const [instructions, setInstructions] = useState("");
    const [busy, setBusy] = useState(false);
    const taken = catalog.skills.some((skill) => skill.skillId === skillId);
    const ready = !!skillId && !!name.trim() && !!description.trim() && !!instructions.trim() && !taken;

    const create = async () => {
        if (!ready || busy) return;
        setBusy(true);
        try {
            const ref = await getAPI(AdminApi).createSkill({ skillId, displayName: name.trim(), description: description.trim(), instructions });
            if (ref) {
                navigator.navigate(`/skills/${ref.skillId}/versions/${ref.version}`);
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <AdminDialog
            wide
            label={<Tlt id="admin.newSkill.label" />}
            title={<Tlt id="admin.newSkill.title" />}
            onClose={onClose}
            actions={
                <>
                    <button className="btn ghost" type="button" onClick={onClose}><Tlt id="admin.cancel" /></button>
                    <button className="btn primary" type="button" onClick={create} disabled={busy || !ready}><Tlt id="admin.newSkill.create" /></button>
                </>
            }>
            <div className="f">
                <label className="lbl" htmlFor="ns-name"><Tlt id="admin.newSkill.name" /></label>
                <input
                    className="fin"
                    id="ns-name"
                    autoFocus
                    value={name}
                    maxLength={128}
                    placeholder={getText(<Tlt id="admin.newSkill.namePlaceholder" />)}
                    onChange={(event) => {
                        setName(event.target.value);
                        if (!idTouched) setSkillId(slugify(event.target.value));
                    }}
                />
            </div>
            <div className="f">
                <label className="lbl" htmlFor="ns-id"><Tlt id="admin.newSkill.id" /></label>
                <input
                    className="fin mono"
                    id="ns-id"
                    value={skillId}
                    maxLength={64}
                    onChange={(event) => {
                        setIdTouched(true);
                        setSkillId(slugify(event.target.value));
                    }}
                />
                <span className="meta" style={taken ? { color: "var(--danger)" } : undefined}>
                    <Tlt id={taken ? "admin.newSkill.idTaken" : "admin.newSkill.idHelp"} />
                </span>
            </div>
            <div className="f">
                <label className="lbl" htmlFor="ns-desc"><Tlt id="admin.newSkill.description" /></label>
                <input
                    className="fin"
                    id="ns-desc"
                    value={description}
                    maxLength={SKILL_DESCRIPTION_MAX}
                    placeholder={getText(<Tlt id="admin.newSkill.descriptionPlaceholder" />)}
                    onChange={(event) => setDescription(event.target.value)}
                />
                <span className="meta"><Tlt id="admin.newSkill.descriptionHelp" /></span>
            </div>
            <div className="f">
                <label className="lbl" htmlFor="ns-ins"><Tlt id="admin.newSkill.instructions" /></label>
                <textarea
                    className="fin mono"
                    id="ns-ins"
                    value={instructions}
                    maxLength={65536}
                    placeholder={getText(<Tlt id="admin.newSkill.instructionsPlaceholder" />)}
                    onChange={(event) => setInstructions(event.target.value)}
                    style={{ height: 320, padding: "10px 12px", resize: "vertical", lineHeight: "20px", fontSize: 12, fontFamily: "var(--font-mono)" }}
                />
                <span className="meta"><Tlt id="admin.newSkill.instructionsHelp" /></span>
            </div>
        </AdminDialog>
    );
}
