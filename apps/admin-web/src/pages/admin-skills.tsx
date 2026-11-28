import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { AdminApi, type AdminSkillCatalog, type AdminSkillRow, REQUIRED_SKILLS, Role, ROLE_MODEL_ALIAS, SkillKind, slugify } from "common";

import { AdminDialog, Agents, ConfirmDialog, useGo } from "../components/admin-ui";
import { notify } from "../helpers/notify";

import "./admin-skills.css";

const TABS = ["catalog", "defaults"] as const;
const ROLES = [Role.SECRETARY, Role.PROJECT_MANAGER, Role.ENGINEER];

type Defaults = Record<Role, string[]>;

const toDefaults = (catalog: AdminSkillCatalog): Defaults =>
    Object.fromEntries(ROLES.map((role) => [role, catalog.roleDefaults.find((entry) => entry.role === role)?.skillIds || []])) as Defaults;

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((value) => b.includes(value));

export default function AdminSkillsPage() {
    const navigator = useNavigator();
    const tab = navigator.getQueries().tab === "defaults" ? "defaults" : "catalog";
    const [catalog, setCatalog] = useState<AdminSkillCatalog>();
    const [defaults, setDefaults] = useState<Defaults>();
    const [removing, setRemoving] = useState<AdminSkillRow>();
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

    const remove = async () => {
        if (!removing) return;
        setBusy(true);
        try {
            await getAPI(AdminApi).removeSkill(removing.skillId);
            notify({ message: getText(<Tlt id="admin.skills.removed" data={{ id: removing.skillId }} />), kind: "ok" });
            setRemoving(undefined);
            await load();
        } finally {
            setBusy(false);
        }
    };

    const saved = catalog && toDefaults(catalog);
    const changed = saved && defaults ? ROLES.filter((role) => !sameSet(saved[role], defaults[role])) : [];

    const saveDefaults = async () => {
        if (!defaults || !changed.length) return;
        setBusy(true);
        try {
            const result = await getAPI(AdminApi).saveRoleDefaults({ roles: changed.map((role) => ({ role, skillIds: defaults[role] })) });
            if (result) {
                setCatalog(result);
                setDefaults(toDefaults(result));
                notify({ message: getText(<Tlt id="admin.skills.defaultsSaved" />), kind: "ok" });
            }
        } finally {
            setBusy(false);
        }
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
                <CatalogTab catalog={catalog} onCreate={() => setCreating(true)} onRemove={setRemoving} />
            )}

            {catalog && defaults && tab === "defaults" && (
                <section className="panel" aria-labelledby="roles-h">
                    <div className="ph">
                        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <h2 id="roles-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.defaults.title" /></h2>
                            <span style={{ fontSize: 13, color: "var(--ink-muted)" }}><Tlt id="admin.defaults.body" /></span>
                        </div>
                        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                            <span className="cell req" style={{ minWidth: 0, cursor: "default" }}><Tlt id="admin.defaults.required" /></span>
                            <span className="cell def" style={{ minWidth: 0, cursor: "default" }}><Tlt id="admin.defaults.default" /></span>
                            <span className="cell" style={{ minWidth: 0, cursor: "default" }}><Tlt id="admin.defaults.off" /></span>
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
                                                <span className="perm"><Tlt id="admin.defaults.model" /> <b>{ROLE_MODEL_ALIAS[role]}</b></span>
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
                                                const required = REQUIRED_SKILLS[role].includes(skill.skillId);
                                                const on = defaults[role].includes(skill.skillId);
                                                const state = required ? "required" : on ? "default" : "off";
                                                return (
                                                    <td key={role}>
                                                        <button
                                                            type="button"
                                                            className={`cell ${required ? "req" : on ? "def" : ""}`}
                                                            aria-pressed={required || on}
                                                            aria-disabled={required}
                                                            aria-label={`${skill.skillId} · ${getText(<Tlt id={`admin.role.${role}`} />)}: ${getText(<Tlt id={`admin.defaults.${state}`} />)}`}
                                                            onClick={() => {
                                                                if (required) return;
                                                                setDefaults({
                                                                    ...defaults,
                                                                    [role]: on ? defaults[role].filter((id) => id !== skill.skillId) : [...defaults[role], skill.skillId],
                                                                });
                                                            }}>
                                                            {required && (
                                                                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 11h12v10H6zM9 11V7a3 3 0 0 1 6 0v4" /></svg>
                                                            )}
                                                            <Tlt id={`admin.defaults.${state}`} />
                                                        </button>
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                    ))}
                            </tbody>
                        </table>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                        <span className="meta"><Tlt id="admin.defaults.foot" /></span>
                        <button className="btn primary" type="button" onClick={saveDefaults} disabled={!changed.length || busy}><Tlt id="admin.defaults.save" /></button>
                    </div>
                </section>
            )}

            {removing && (
                <ConfirmDialog
                    label={<Tlt id="admin.skills.removeLabel" />}
                    title={<Tlt id="admin.skills.removeTitle" data={{ id: removing.skillId }} />}
                    body={<Tlt id="admin.skills.removeBody" />}
                    confirm={<Tlt id="admin.skills.remove" />}
                    danger
                    busy={busy}
                    onConfirm={remove}
                    onClose={() => setRemoving(undefined)}
                />
            )}

            {creating && catalog && <NewSkillDialog catalog={catalog} onClose={() => setCreating(false)} />}
        </div>
    );
}

function CatalogTab({ catalog, onCreate, onRemove }: { catalog: AdminSkillCatalog; onCreate: () => void; onRemove: (skill: AdminSkillRow) => void }) {
    const go = useGo();
    const small = { height: 28, padding: "0 8px", fontSize: 12 };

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
                            <th scope="col"><Tlt id="admin.skills.col.kind" /></th>
                            <th scope="col"><Tlt id="admin.skills.col.needs" /></th>
                            <th scope="col"><Tlt id="admin.skills.col.older" /></th>
                            <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.skills.col.using" /></th>
                            <th scope="col"><span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}><Tlt id="admin.skills.col.actions" /></span></th>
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
                                        <span className={`b ${skill.kind === SkillKind.CORE ? "idle" : "ok"}`}><span className="d" /><Tlt id={`admin.kind.${skill.kind}`} /></span>
                                    </td>
                                    <td className="meta">{skill.needs.length ? skill.needs.join(" · ") : "—"}</td>
                                    <td>
                                        <span className="mono" style={{ fontSize: 12, color: skill.agentsOnOlder ? "var(--amber)" : "var(--ink-faint)" }}>
                                            {skill.agentsOnOlder ? <Agents count={skill.agentsOnOlder} /> : "—"}
                                        </span>
                                    </td>
                                    <td className="num">{skill.agents}</td>
                                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                        <a className="btn ghost" href={href} onClick={go(href)} style={small}><Tlt id="admin.skills.open" /></a>
                                        {skill.kind === SkillKind.CATALOG && (
                                            <button className="btn ghost" type="button" style={small} onClick={() => onRemove(skill)}><Tlt id="admin.skills.remove" /></button>
                                        )}
                                    </td>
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

//-- a new catalog skill: v1 starts as a draft and opens in the version editor
function NewSkillDialog({ catalog, onClose }: { catalog: AdminSkillCatalog; onClose: () => void }) {
    const navigator = useNavigator();
    const [name, setName] = useState("");
    const [skillId, setSkillId] = useState("");
    const [idTouched, setIdTouched] = useState(false);
    const [description, setDescription] = useState("");
    const [needs, setNeeds] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const tools = [...new Set(catalog.skills.flatMap((skill) => skill.needs))].sort();
    const taken = catalog.skills.some((skill) => skill.skillId === skillId);

    const create = async () => {
        if (!skillId || !name.trim() || taken) return;
        setBusy(true);
        try {
            const ref = await getAPI(AdminApi).createSkill({ skillId, displayName: name.trim(), description: description.trim() || undefined, needs });
            if (ref) {
                navigator.navigate(`/skills/${ref.skillId}/versions/${ref.version}`);
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <AdminDialog
            label={<Tlt id="admin.newSkill.label" />}
            title={<Tlt id="admin.newSkill.title" />}
            onClose={onClose}
            actions={
                <>
                    <button className="btn ghost" type="button" onClick={onClose}><Tlt id="admin.cancel" /></button>
                    <button className="btn primary" type="button" onClick={create} disabled={busy || !skillId || !name.trim() || taken}><Tlt id="admin.newSkill.create" /></button>
                </>
            }>
            <div className="f">
                <label className="lbl" htmlFor="ns-name"><Tlt id="admin.newSkill.name" /></label>
                <input
                    className="fin"
                    id="ns-name"
                    autoFocus
                    value={name}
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
                <textarea className="fin" id="ns-desc" value={description} onChange={(event) => setDescription(event.target.value)} style={{ height: 72, padding: "8px 12px", resize: "vertical" }} />
            </div>
            <div className="f">
                <span className="lbl"><Tlt id="admin.newSkill.needs" /></span>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {tools.map((tool) => {
                        const on = needs.includes(tool);
                        return (
                            <button key={tool} type="button" className={`chip ${on ? "on" : ""}`} aria-pressed={on} onClick={() => setNeeds(on ? needs.filter((need) => need !== tool) : [...needs, tool])}>
                                {tool}
                            </button>
                        );
                    })}
                </div>
            </div>
            <div className="kv" style={{ borderBottom: 0, paddingBottom: 0 }}>
                <span><Tlt id="admin.newSkill.kind" /></span>
                <span><Tlt id="admin.newSkill.kindValue" /></span>
            </div>
        </AdminDialog>
    );
}
