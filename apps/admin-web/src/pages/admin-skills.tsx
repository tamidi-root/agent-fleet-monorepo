import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { AdminApi, type AdminRoleSkills, type AdminSkillCatalog, type AdminSkillPack, Role, SKILL_DESCRIPTION_MAX, slugify } from "common";

import { AdminDialog, Agents, PanelEdit, useGo } from "../components/admin-ui";
import { notify } from "../helpers/notify";

import "./admin-skills.css";

const TABS = ["catalog", "defaults"] as const;
const ROLES = [Role.SECRETARY, Role.PROJECT_MANAGER, Role.ENGINEER];

export default function AdminSkillsPage() {
    const navigator = useNavigator();
    const tab = navigator.getQueries().tab === "defaults" ? "defaults" : "catalog";
    const [catalog, setCatalog] = useState<AdminSkillCatalog>();
    const [creating, setCreating] = useState(false);

    useEffect(() => {
        (async () => setCatalog(await getAPI(AdminApi).getSkillCatalog()))();
    }, []);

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

            {catalog && tab === "catalog" && <CatalogTab catalog={catalog} onCreate={() => setCreating(true)} />}
            {catalog && tab === "defaults" && <RoleDefaultsTab catalog={catalog} onSaved={setCatalog} />}

            {creating && catalog && <NewSkillDialog catalog={catalog} onClose={() => setCreating(false)} />}
        </div>
    );
}

//-- per role (a tab each): required skills, optional skills the tenant owner may add, and packs of optional ones;
//-- one role is edited at a time, the others wait until it is saved or cancelled
function RoleDefaultsTab({ catalog, onSaved }: { catalog: AdminSkillCatalog; onSaved: (catalog: AdminSkillCatalog) => void }) {
    const [role, setRole] = useState(ROLES[0]);
    const [draft, setDraft] = useState<AdminRoleSkills>();
    const [busy, setBusy] = useState(false);
    const saved = catalog.roleDefaults.find((entry) => entry.role === role);
    const shown = draft || saved || { requiredSkillIds: [], optionalSkillIds: [], packs: [] };
    const published = catalog.skills.filter((skill) => !!skill.currentVersion).map((skill) => skill.skillId);

    const edit = () => setDraft({ requiredSkillIds: [...shown.requiredSkillIds], optionalSkillIds: [...shown.optionalSkillIds], packs: shown.packs.map((pack) => ({ ...pack, skillIds: [...pack.skillIds] })) });

    const toggled = (list: string[], skillId: string) => (list.includes(skillId) ? list.filter((id) => id !== skillId) : [...list, skillId]);

    //-- a skill is required or optional; one that leaves optional leaves the packs
    const setRequired = (skillId: string) => {
        if (!draft) return;
        const requiredSkillIds = toggled(draft.requiredSkillIds, skillId);
        const optionalSkillIds = draft.optionalSkillIds.filter((id) => !requiredSkillIds.includes(id));
        setDraft({ requiredSkillIds, optionalSkillIds, packs: draft.packs.map((pack) => ({ ...pack, skillIds: pack.skillIds.filter((id) => optionalSkillIds.includes(id)) })) });
    };

    const setOptional = (skillId: string) => {
        if (!draft) return;
        const optionalSkillIds = toggled(draft.optionalSkillIds, skillId);
        setDraft({ ...draft, optionalSkillIds, packs: draft.packs.map((pack) => ({ ...pack, skillIds: pack.skillIds.filter((id) => optionalSkillIds.includes(id)) })) });
    };

    const setPack = (index: number, pack: AdminSkillPack) => draft && setDraft({ ...draft, packs: draft.packs.map((item, at) => (at === index ? pack : item)) });

    const save = async () => {
        if (!draft) return;
        if (draft.packs.some((pack) => !pack.name.trim())) {
            notify({ message: getText(<Tlt id="admin.defaults.packNameRequired" />), kind: "error" });
            return;
        }
        setBusy(true);
        try {
            const result = await getAPI(AdminApi).saveRoleSkills(role, draft);
            if (result) {
                onSaved(result);
                setDraft(undefined);
                notify({ message: getText(<Tlt id="admin.skills.defaultsSaved" data={{ role: getText(<Tlt id={`admin.role.${role}`} />) }} />), kind: "ok" });
            }
        } finally {
            setBusy(false);
        }
    };

    const chips = (skillIds: string[]) =>
        skillIds.length ? (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {skillIds.map((skillId) => <span key={skillId} className="chip" style={{ cursor: "default" }}>{skillId}</span>)}
            </div>
        ) : (
            <span className="meta">—</span>
        );

    const picker = (skillIds: string[], on: string[], onToggle: (skillId: string) => void) =>
        skillIds.length ? (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {skillIds.map((skillId) => (
                    <button key={skillId} type="button" className={`chip ${on.includes(skillId) ? "on" : ""}`} aria-pressed={on.includes(skillId)} onClick={() => onToggle(skillId)}>
                        {skillId}
                    </button>
                ))}
            </div>
        ) : (
            <span className="meta">—</span>
        );

    return (
        <section className="panel" aria-labelledby="roles-h">
            <div className="ph">
                <div style={{ flex: "1 1 360px", minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                    <h2 id="roles-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.defaults.title" /></h2>
                    <span style={{ fontSize: 13, color: "var(--ink-muted)" }}><Tlt id="admin.defaults.body" /></span>
                </div>
                <div style={{ flex: "none", minWidth: 140, display: "flex", justifyContent: "flex-end" }}>
                    <PanelEdit editing={!!draft} busy={busy} onEdit={edit} onCancel={() => setDraft(undefined)} onSave={save} />
                </div>
            </div>

            <div role="tablist" aria-label={getText(<Tlt id="admin.skills.tab.defaults" />)} style={{ display: "flex", borderBottom: "1px solid var(--line-100)" }}>
                {ROLES.map((item) => {
                    const locked = !!draft && item !== role;
                    return (
                        <button
                            key={item}
                            type="button"
                            role="tab"
                            className={`tab ${item === role ? "sel" : ""}`}
                            aria-selected={item === role}
                            aria-disabled={locked}
                            title={locked ? getText(<Tlt id="admin.defaults.lockedWhileEditing" />) : undefined}
                            onClick={() => !locked && setRole(item)}>
                            <Tlt id={`admin.role.${item}`} />
                        </button>
                    );
                })}
            </div>
            <span className="perm"><Tlt id={`admin.defaults.perms.${role}`} /></span>

            <div className="f">
                <span className="lbl"><Tlt id="admin.defaults.required" /></span>
                {draft ? picker(published, draft.requiredSkillIds, setRequired) : chips(shown.requiredSkillIds)}
                {draft && <span className="meta"><Tlt id="admin.defaults.requiredHelp" /></span>}
            </div>

            <div className="f">
                <span className="lbl"><Tlt id="admin.defaults.optional" /></span>
                {draft ? picker(published.filter((skillId) => !draft.requiredSkillIds.includes(skillId)), draft.optionalSkillIds, setOptional) : chips(shown.optionalSkillIds)}
                {draft && <span className="meta"><Tlt id="admin.defaults.optionalHelp" /></span>}
            </div>

            <div className="f">
                <span className="lbl"><Tlt id="admin.defaults.packs" /></span>
                {draft && <span className="meta"><Tlt id="admin.defaults.packsHelp" /></span>}
                {!shown.packs.length && <span className="meta"><Tlt id="admin.defaults.noPacks" /></span>}
                {shown.packs.map((pack, index) => (
                    <div key={pack.id || index} className="tile">
                        {draft ? (
                            <>
                                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                    <input
                                        className="fin"
                                        style={{ flex: "1 1 200px" }}
                                        value={pack.name}
                                        maxLength={64}
                                        aria-label={getText(<Tlt id="admin.defaults.packName" />)}
                                        placeholder={getText(<Tlt id="admin.defaults.packName" />)}
                                        onChange={(event) => setPack(index, { ...pack, name: event.target.value })}
                                    />
                                    <input
                                        className="fin"
                                        style={{ flex: "2 1 280px" }}
                                        value={pack.description || ""}
                                        maxLength={SKILL_DESCRIPTION_MAX}
                                        aria-label={getText(<Tlt id="admin.defaults.packDescription" />)}
                                        placeholder={getText(<Tlt id="admin.defaults.packDescription" />)}
                                        onChange={(event) => setPack(index, { ...pack, description: event.target.value })}
                                    />
                                    <button className="btn ghost" type="button" onClick={() => setDraft({ ...draft, packs: draft.packs.filter((_, at) => at !== index) })}>
                                        <Tlt id="admin.defaults.removePack" />
                                    </button>
                                </div>
                                {picker(draft.optionalSkillIds, pack.skillIds, (skillId) => setPack(index, { ...pack, skillIds: toggled(pack.skillIds, skillId) }))}
                            </>
                        ) : (
                            <>
                                <div style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
                                    <span className="val">{pack.name}</span>
                                    {pack.description && <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>{pack.description}</span>}
                                </div>
                                {chips(pack.skillIds)}
                            </>
                        )}
                    </div>
                ))}
                {draft && (
                    <button className="btn secondary" type="button" style={{ alignSelf: "flex-start", height: 32 }} onClick={() => setDraft({ ...draft, packs: [...draft.packs, { id: "", name: "", skillIds: [] }] })}>
                        <Tlt id="admin.defaults.addPack" />
                    </button>
                )}
            </div>

            <span className="meta"><Tlt id="admin.defaults.foot" /></span>
        </section>
    );
}

function CatalogTab({ catalog, onCreate }: { catalog: AdminSkillCatalog; onCreate: () => void }) {
    const go = useGo();
    const [query, setQuery] = useState("");
    const needle = query.trim().toLowerCase();
    const skills = needle ? catalog.skills.filter((skill) => skill.skillId.includes(needle) || skill.displayName.toLowerCase().includes(needle)) : catalog.skills;

    return (
        <section className="panel" aria-labelledby="sk-h">
            <div className="ph">
                <h2 id="sk-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.skills.catalog" data={{ count: String(catalog.skills.length) }} /></h2>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <input
                        className="in w"
                        type="search"
                        value={query}
                        aria-label={getText(<Tlt id="admin.skills.filter" />)}
                        placeholder={getText(<Tlt id="admin.skills.filter" />)}
                        onChange={(event) => setQuery(event.target.value)}
                    />
                    <button className="btn secondary" type="button" style={{ height: 32 }} onClick={onCreate}><Tlt id="admin.skills.new" /></button>
                </div>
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
                        {skills.map((skill) => {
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
            {!!catalog.skills.length && !skills.length && <p className="meta" style={{ margin: 0 }}><Tlt id="admin.skills.noMatch" data={{ query: query.trim() }} /></p>}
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
