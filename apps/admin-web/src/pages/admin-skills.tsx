import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Fields } from "ui";

import { AdminApi, type AdminRoleSkills, type AdminSkillCatalog, type AdminSkillPack, Role, type SaveSkillPackBody, SKILL_DESCRIPTION_MAX, slugify } from "common";

import { AdminDialog, Agents, ConfirmDialog, PanelEdit, useGo } from "../components/admin-ui";
import { notify } from "../helpers/notify";
import { exportSkills, importSkill, type ImportOutcome, type ImportResult, readSkillFiles } from "../helpers/skill-files";
import { download } from "../helpers/zip";

import "./admin-skills.css";

const TABS = ["catalog", "packs", "defaults"] as const;
const ROLES = [Role.SECRETARY, Role.PROJECT_MANAGER, Role.ENGINEER];

export default function AdminSkillsPage() {
    const navigator = useNavigator();
    const tab = TABS.find((key) => key === navigator.getQueries().tab) || "catalog";
    const [catalog, setCatalog] = useState<AdminSkillCatalog>();
    const [creating, setCreating] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [importing, setImporting] = useState<File[]>();
    const picker = useRef<HTMLInputElement>(null);

    const reload = async () => setCatalog(await getAPI(AdminApi).getSkillCatalog());

    useEffect(() => {
        reload();
    }, []);

    const exportAll = async () => {
        if (exporting) return;
        setExporting(true);
        try {
            const { zip, count } = await exportSkills();
            download(zip, `skills-${new Date().toISOString().slice(0, 10)}.zip`);
            notify({ message: getText(<Tlt id="admin.skills.exported" data={{ count: String(count) }} />), kind: "ok" });
        } finally {
            setExporting(false);
        }
    };

    return (
        <div className="pg-admin-skills af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl"><Tlt id="admin.label" /></span>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="admin.skills.title" /></h1>
                    <p style={{ margin: 0, color: "var(--ink-muted)", maxWidth: 680 }}><Tlt id="admin.skills.body" /></p>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                    <button className="btn secondary" type="button" onClick={() => picker.current?.click()} disabled={!catalog || !!importing}>
                        <Tlt id="admin.skills.import" />
                    </button>
                    <button className="btn secondary" type="button" onClick={exportAll} disabled={!catalog || exporting} aria-busy={exporting}>
                        <Tlt id={exporting ? "admin.skills.exporting" : "admin.skills.export"} />
                    </button>
                    <input
                        ref={picker}
                        type="file"
                        accept=".json,application/json"
                        multiple
                        hidden
                        aria-label={getText(<Tlt id="admin.skills.import" />)}
                        onChange={(event) => {
                            const files = [...(event.target.files || [])];
                            event.target.value = "";
                            if (files.length) setImporting(files);
                        }}
                    />
                </div>
            </div>

            <div role="tablist" aria-label="Skills" style={{ display: "flex", borderBottom: "1px solid var(--line-100)", marginBottom: -4 }}>
                {TABS.map((key) => (
                    <button
                        key={key}
                        type="button"
                        role="tab"
                        className={`tab ${key === tab ? "sel" : ""}`}
                        aria-selected={key === tab}
                        onClick={() => navigator.navigate(key === "catalog" ? "/skills" : `/skills?tab=${key}`, { replace: true })}>
                        <Tlt id={`admin.skills.tab.${key}`} />
                    </button>
                ))}
            </div>

            {catalog && tab === "catalog" && <CatalogTab catalog={catalog} onCreate={() => setCreating(true)} />}
            {catalog && tab === "packs" && <PacksTab catalog={catalog} onSaved={setCatalog} />}
            {catalog && tab === "defaults" && <RoleDefaultsTab catalog={catalog} onSaved={setCatalog} />}

            {creating && catalog && <NewSkillDialog catalog={catalog} onClose={() => setCreating(false)} />}
            {importing && catalog && <ImportDialog files={importing} catalog={catalog} onDone={reload} onClose={() => setImporting(undefined)} />}
        </div>
    );
}

//-- every skill pack: its name, what it is for and its skills; Add and Edit open the pack dialog
function PacksTab({ catalog, onSaved }: { catalog: AdminSkillCatalog; onSaved: (catalog: AdminSkillCatalog) => void }) {
    const [dialog, setDialog] = useState<{ pack?: AdminSkillPack }>();
    const [removing, setRemoving] = useState<AdminSkillPack>();
    const [busy, setBusy] = useState(false);
    const published = catalog.skills.filter((skill) => !!skill.currentVersion).map((skill) => skill.skillId);

    const run = async (call: () => Promise<AdminSkillCatalog | undefined>, message: string) => {
        if (busy) return false;
        setBusy(true);
        try {
            const result = await call();
            if (result) {
                onSaved(result);
                notify({ message, kind: "ok" });
            }
            return !!result;
        } finally {
            setBusy(false);
        }
    };

    const save = async (body: SaveSkillPackBody) => {
        const pack = dialog?.pack;
        const done = await run(
            () => (pack ? getAPI(AdminApi).updateSkillPack(pack.id, body) : getAPI(AdminApi).createSkillPack(body)),
            getText(<Tlt id="admin.packs.saved" data={{ name: body.name }} />),
        );
        if (done) setDialog(undefined);
    };

    return (
        <section className="panel" aria-labelledby="pk-h">
            <div className="ph">
                <h2 id="pk-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.packs.title" data={{ count: String(catalog.packs.length) }} /></h2>
                <button className="btn secondary" type="button" style={{ height: 32 }} onClick={() => setDialog({})}><Tlt id="admin.packs.add" /></button>
            </div>
            {catalog.packs.length ? (
                <ul className="packs">
                    {catalog.packs.map((pack) => (
                        <li key={pack.id}>
                            <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
                                <div style={{ display: "flex", alignItems: "baseline", gap: 10, minWidth: 0 }}>
                                    <span className="pack-name">{pack.name}</span>
                                    {pack.description && <span className="pack-desc">{pack.description}</span>}
                                </div>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                    {pack.skillIds.map((skillId) => <span key={skillId} className="tag">{skillId}</span>)}
                                </div>
                            </div>
                            <div className="pack-actions">
                                <button className="btn ghost" type="button" onClick={() => setDialog({ pack })}><Tlt id="admin.edit" /></button>
                                <button className="btn ghost pack-remove" type="button" onClick={() => setRemoving(pack)}><Tlt id="admin.packs.remove" /></button>
                            </div>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="meta" style={{ margin: 0 }}><Tlt id="admin.packs.empty" /></p>
            )}
            {dialog && <PackDialog pack={dialog.pack} options={published} busy={busy} onClose={() => setDialog(undefined)} onSave={save} />}
            {removing && (
                <ConfirmDialog
                    label={<Tlt id="admin.packs.label" />}
                    title={<Tlt id="admin.packs.removeTitle" data={{ name: removing.name }} />}
                    body={<Tlt id="admin.packs.removeBody" />}
                    confirm={<Tlt id="admin.packs.remove" />}
                    danger
                    busy={busy}
                    onClose={() => setRemoving(undefined)}
                    onConfirm={async () => {
                        if (await run(() => getAPI(AdminApi).removeSkillPack(removing.id), getText(<Tlt id="admin.packs.removed" data={{ name: removing.name }} />))) setRemoving(undefined);
                    }}
                />
            )}
        </section>
    );
}

//-- a pack added or edited: its name, what it is for and its skills (any published skill)
function PackDialog({ pack: initial, options, busy, onSave, onClose }: { pack?: AdminSkillPack; options: string[]; busy: boolean; onSave: (pack: SaveSkillPackBody) => void; onClose: () => void }) {
    const [pack, setPack] = useState<SaveSkillPackBody>({ name: initial?.name || "", description: initial?.description, skillIds: [...(initial?.skillIds || [])] });
    const ready = !!pack.name.trim() && pack.skillIds.length > 0;
    const save = () => ready && onSave({ name: pack.name.trim(), description: pack.description?.trim() || undefined, skillIds: pack.skillIds });
    return (
        <AdminDialog
            label={<Tlt id="admin.packs.label" />}
            title={initial ? initial.name : <Tlt id="admin.packs.new" />}
            onClose={onClose}
            actions={
                <>
                    <button className="btn ghost" type="button" onClick={onClose}><Tlt id="admin.cancel" /></button>
                    <button className="btn primary" type="button" onClick={save} disabled={busy || !ready} aria-busy={busy}><Tlt id={initial ? "admin.save" : "admin.packs.create"} /></button>
                </>
            }>
            <Fields busy={busy}>
            <div className="f">
                <label className="lbl" htmlFor="np-name"><Tlt id="admin.packs.name" /></label>
                <input className="fin" id="np-name" autoFocus value={pack.name} maxLength={64} onChange={(event) => setPack({ ...pack, name: event.target.value })} />
            </div>
            <div className="f">
                <label className="lbl" htmlFor="np-description"><Tlt id="admin.packs.description" /></label>
                <input className="fin" id="np-description" value={pack.description || ""} maxLength={SKILL_DESCRIPTION_MAX} onChange={(event) => setPack({ ...pack, description: event.target.value })} />
            </div>
            <div className="f">
                <label className="lbl" htmlFor="np-skills"><Tlt id="admin.packs.skills" /></label>
                <SkillTags id="np-skills" values={pack.skillIds} options={options} editing onChange={(skillIds) => setPack({ ...pack, skillIds })} empty={null} unavailable={<Tlt id="admin.packs.noOptions" />} />
            </div>
            </Fields>
        </AdminDialog>
    );
}

//-- per role (a tab each): the skills every hire of the role has, and the packs ticked by default on hire. Any other
//-- published skill can be added to an agent of any role. One role is edited at a time.
function RoleDefaultsTab({ catalog, onSaved }: { catalog: AdminSkillCatalog; onSaved: (catalog: AdminSkillCatalog) => void }) {
    const [role, setRole] = useState(ROLES[0]);
    const [draft, setDraft] = useState<AdminRoleSkills>();
    const [busy, setBusy] = useState(false);
    const saved: AdminRoleSkills = catalog.roleDefaults.find((entry) => entry.role === role) || { requiredSkillIds: [], suggestedPackIds: [] };
    const shown = draft || saved;
    const published = catalog.skills.filter((skill) => !!skill.currentVersion).map((skill) => skill.skillId);
    const packName = (id: string) => catalog.packs.find((pack) => pack.id === id)?.name || id;

    const save = async () => {
        if (!draft || busy) return;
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

    return (
        <section className="panel" aria-label={getText(<Tlt id="admin.skills.tab.defaults" />)}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, borderBottom: "1px solid var(--line-100)" }}>
                <div role="tablist" aria-label={getText(<Tlt id="admin.skills.tab.defaults" />)} style={{ display: "flex" }}>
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
                <PanelEdit editing={!!draft} busy={busy} onEdit={() => setDraft({ requiredSkillIds: [...saved.requiredSkillIds], suggestedPackIds: [...saved.suggestedPackIds] })} onCancel={() => setDraft(undefined)} onSave={save} />
            </div>

            <Fields busy={busy}>
            <div className="f">
                <span className="lbl"><Tlt id="admin.defaults.required" /></span>
                <SkillTags id="rs-required" values={shown.requiredSkillIds} options={published} editing={!!draft} onChange={(requiredSkillIds) => draft && setDraft({ ...draft, requiredSkillIds })} empty={<Tlt id="admin.defaults.none" />} />
            </div>

            <div className="f">
                <span className="lbl"><Tlt id="admin.defaults.suggestedPacks" /></span>
                <SkillTags
                    id="rs-packs"
                    values={shown.suggestedPackIds}
                    options={catalog.packs.map((pack) => pack.id)}
                    labelOf={packName}
                    editing={!!draft}
                    onChange={(suggestedPackIds) => draft && setDraft({ ...draft, suggestedPackIds })}
                    empty={<Tlt id="admin.defaults.none" />}
                    unavailable={<Tlt id="admin.defaults.noPacks" />}
                    placeholder={getText(<Tlt id="admin.defaults.addPack" />)}
                />
                <span className="help" style={{ color: "var(--ink-muted)" }}><Tlt id="admin.defaults.suggestedHelp" /></span>
            </div>
            </Fields>
        </section>
    );
}

//-- a list of skills as tags. Editing: type to filter the offered skills in the list below, pick one by click,
//-- arrows + Enter; × or Backspace removes. Read mode: the same box with only the tags, so the card keeps its height.
function SkillTags({ id, values, options, editing, onChange, empty, unavailable, labelOf = (value) => value, placeholder }: { id: string; values: string[]; options: string[]; editing: boolean; onChange: (values: string[]) => void; empty: ReactNode; unavailable?: ReactNode; labelOf?: (value: string) => string; placeholder?: string }) {
    const [text, setText] = useState("");
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const left = options.filter((option) => !values.includes(option));
    const typed = text.trim().toLowerCase();
    const matches = left.filter((option) => labelOf(option).toLowerCase().includes(typed));
    const add = (skillId?: string) => {
        if (!skillId) return;
        onChange([...values, skillId]);
        setText("");
        setActive(0);
    };
    const removeLabel = getText(<Tlt id="admin.defaults.removeSkill" />);
    return (
        <div
            className={`fin tags ${editing ? "" : "ro"}`}
            onClick={(event) =>
                editing && (event.currentTarget.querySelector("input") as HTMLInputElement | null)?.focus()
            }
        >
            {values.map((value) => (
                <span key={value} className="tag">
                    <span>{labelOf(value)}</span>
                    <button
                        type="button"
                        tabIndex={editing ? 0 : -1}
                        aria-hidden={!editing}
                        aria-label={`${removeLabel} ${labelOf(value)}`}
                        onClick={() => editing && onChange(values.filter((item) => item !== value))}
                    >
                        ×
                    </button>
                </span>
            ))}
            {!editing && !values.length && <span className="meta">{empty}</span>}
            {editing ? (
                <input
                    id={id}
                    role="combobox"
                    aria-expanded={open}
                    aria-controls={`${id}-menu`}
                    value={text}
                    placeholder={values.length ? "" : placeholder || getText(<Tlt id="admin.defaults.addSkill" />)}
                    autoComplete="off"
                    onFocus={() => setOpen(true)}
                    onBlur={() => setOpen(false)}
                    onChange={(event) => {
                        setText(event.target.value);
                        setActive(0);
                        setOpen(true);
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                            event.preventDefault();
                            setOpen(true);
                            if (matches.length)
                                setActive(
                                    (active + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length,
                                );
                        } else if (event.key === "Enter") {
                            event.preventDefault();
                            add(matches[active] || matches[0]);
                        } else if (event.key === "Escape" && open) {
                            event.nativeEvent.stopPropagation();
                            setOpen(false);
                        }
                        else if (event.key === "Backspace" && !text && values.length) onChange(values.slice(0, -1));
                    }}
                />
            ) : (
                <span className="tags-space" aria-hidden />
            )}
            {editing && open && (
                <ul className="sk-menu" id={`${id}-menu`} role="listbox">
                    {!options.length && unavailable ? (
                        <li className="meta">{unavailable}</li>
                    ) : !matches.length ? (
                        <li className="meta">
                            <Tlt id={left.length ? "admin.defaults.noMatch" : "admin.defaults.allAdded"} />
                        </li>
                    ) : (
                        matches.map((option, index) => (
                            <li
                                key={option}
                                role="option"
                                aria-selected={index === active}
                                className={index === active ? "on" : ""}
                                onMouseDown={(event) => event.preventDefault()}
                                onMouseEnter={() => setActive(index)}
                                onClick={() => add(option)}
                            >
                                {labelOf(option)}
                            </li>
                        ))
                    )}
                </ul>
            )}
        </div>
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
                    <button className="btn primary" type="button" onClick={create} disabled={busy || !ready} aria-busy={busy}><Tlt id="admin.newSkill.create" /></button>
                </>
            }>
            <Fields busy={busy}>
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
            </Fields>
        </AdminDialog>
    );
}

const outcomeText = (outcome: ImportOutcome) => {
    switch (outcome.kind) {
        case "newVersion":
            return <Tlt id="admin.skills.importOutcome.newVersion" data={{ n: String(outcome.version) }} />;
        case "failed":
            return outcome.reason === "error" ? outcome.detail || <Tlt id="admin.skills.importOutcome.error" /> : <Tlt id={`admin.skills.importOutcome.${outcome.reason}`} data={{ file: outcome.detail || "" }} />;
        default:
            return <Tlt id={`admin.skills.importOutcome.${outcome.kind}`} />;
    }
};

//-- imports the picked files one skill at a time, then lists what happened to each; running it again is safe
function ImportDialog({ files, catalog, onDone, onClose }: { files: File[]; catalog: AdminSkillCatalog; onDone: () => void; onClose: () => void }) {
    const [results, setResults] = useState<ImportResult[]>([]);
    const [total, setTotal] = useState<number>();
    const [running, setRunning] = useState(true);
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return;
        started.current = true;
        (async () => {
            const { skills, failed } = await readSkillFiles(files);
            const known = new Set(catalog.skills.map((skill) => skill.skillId));
            setTotal(skills.length + failed.length);
            setResults(failed);
            for (const skill of skills) {
                let outcome: ImportOutcome;
                try {
                    outcome = await importSkill(skill, known);
                } catch (err) {
                    const detail = err && typeof err === "object" && "message" in err && typeof err.message === "string" ? err.message : undefined;
                    outcome = { kind: "failed", reason: "error", detail };
                }
                setResults((done) => [...done, { name: skill.skillId, outcome }]);
            }
            setRunning(false);
            onDone();
        })();
    }, [files, catalog, onDone]);

    const count = (kinds: ImportOutcome["kind"][]) => String(results.filter((result) => kinds.includes(result.outcome.kind)).length);

    return (
        <AdminDialog
            wide
            label={<Tlt id="admin.skills.removeLabel" />}
            title={<Tlt id="admin.skills.importTitle" />}
            onClose={() => !running && onClose()}
            actions={
                <button className="btn primary" type="button" onClick={onClose} disabled={running}>
                    <Tlt id="admin.skills.importClose" />
                </button>
            }>
            <span className="meta" role="status">
                {running ? (
                    <Tlt id="admin.skills.importing" data={{ done: String(results.length), total: String(total ?? files.length) }} />
                ) : (
                    <Tlt
                        id="admin.skills.importSummary"
                        data={{ created: count(["created"]), updated: count(["newVersion", "details"]), unchanged: count(["unchanged"]), failed: count(["failed"]) }}
                    />
                )}
            </span>
            {!!results.length && (
                <div style={{ maxHeight: 360, overflowY: "auto" }}>
                    <table>
                        <tbody>
                            {results.map((result, index) => (
                                <tr key={`${result.name}-${index}`}>
                                    <td className="mono" style={{ fontSize: 12 }}>{result.name}</td>
                                    <td className="meta" style={result.outcome.kind === "failed" ? { color: "var(--danger)" } : undefined}>{outcomeText(result.outcome)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </AdminDialog>
    );
}
