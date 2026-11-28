import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import { AdminApi, type AdminSkillDetail, type AdminSkillVersionRow, formatDate, SkillVersionStatus } from "common";

import { Agents, ConfirmDialog, PanelEdit, useGo, VersionStatusBadge } from "../components/admin-ui";
import { notify } from "../helpers/notify";

import "./admin-skill.css";

export default function AdminSkillPage() {
    const navigator = useNavigator();
    const go = useGo();
    const skillId = navigator.getParams().id;
    const [skill, setSkill] = useState<AdminSkillDetail>();
    const [editing, setEditing] = useState(false);
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [deprecating, setDeprecating] = useState<number>();
    const [removing, setRemoving] = useState(false);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        (async () => setSkill(await getAPI(AdminApi).getSkill(skillId)))();
    }, [skillId]);

    if (!skill) {
        return <div className="pg-admin-skill af-page" />;
    }

    const save = async () => {
        if (!name.trim()) {
            notify({ message: getText(<Tlt id="admin.skill.nameRequired" />), kind: "error" });
            return;
        }
        setBusy(true);
        try {
            const updated = await getAPI(AdminApi).updateSkill(skill.skillId, { displayName: name.trim(), description: description.trim() || undefined });
            if (updated) {
                setSkill(updated);
                setEditing(false);
            }
        } finally {
            setBusy(false);
        }
    };

    const newVersion = async () => {
        setBusy(true);
        try {
            const ref = await getAPI(AdminApi).openDraft(skill.skillId);
            if (ref) {
                navigator.navigate(`/skills/${ref.skillId}/versions/${ref.version}`);
            }
        } finally {
            setBusy(false);
        }
    };

    const deprecate = async () => {
        if (deprecating === undefined) return;
        setBusy(true);
        try {
            const updated = await getAPI(AdminApi).deprecate(skill.skillId, deprecating);
            if (updated) {
                setSkill(updated);
                notify({ message: getText(<Tlt id="admin.skill.deprecated" data={{ id: skill.skillId, n: String(deprecating) }} />), kind: "ok" });
            }
            setDeprecating(undefined);
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        setBusy(true);
        try {
            const result = await getAPI(AdminApi).removeSkill(skill.skillId);
            if (result) {
                notify({ message: getText(<Tlt id="admin.skills.removed" data={{ id: skill.skillId }} />), kind: "ok" });
                navigator.navigate("/skills");
            }
        } finally {
            setBusy(false);
        }
    };

    const currentDeprecated = skill.versions.some((version) => version.version === skill.currentVersion && version.status === SkillVersionStatus.DEPRECATED);
    const published = skill.versions.filter((version) => version.status !== SkillVersionStatus.DRAFT);
    const roles = [...skill.requiredFor, ...skill.defaultFor];
    const swatch = (version: AdminSkillVersionRow) =>
        version.status === SkillVersionStatus.CURRENT ? "var(--signal)" : version.agents ? "var(--amber)" : undefined;

    return (
        <div className="pg-admin-skill af-page">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl">
                        <a href="/skills" onClick={go("/skills")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="admin.skills.title" /></a> / {skill.skillId}
                    </span>
                    <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                        <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}>{skill.skillId}</h1>
                        <span className="meta">
                            {skill.currentVersion ? (
                                <Tlt id={currentDeprecated ? "admin.skill.currentDeprecated" : "admin.skill.current"} data={{ n: String(skill.currentVersion) }} />
                            ) : (
                                <Tlt id="admin.skill.notPublished" />
                            )}
                        </span>
                    </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {/* aria-disabled rather than disabled so the tooltip shows on hover; the API refuses too */}
                    <button
                        className="btn danger"
                        type="button"
                        style={{ height: 40 }}
                        aria-disabled={skill.agents > 0 || busy}
                        title={skill.agents ? getText(<Tlt id={skill.agents === 1 ? "admin.skills.usedByOne" : "admin.skills.usedBy"} data={{ count: String(skill.agents) }} />) : undefined}
                        onClick={() => !skill.agents && !busy && setRemoving(true)}>
                        <Tlt id="admin.skills.remove" />
                    </button>
                    <button className="btn primary" type="button" onClick={newVersion} disabled={busy} style={{ height: 40 }}><Tlt id="admin.skill.newVersion" /></button>
                </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 20, alignItems: "stretch" }}>
                <section className="panel" aria-labelledby="ab-h">
                    <div className="ph">
                        <h2 id="ab-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.skill.about" /></h2>
                        <PanelEdit
                            editing={editing}
                            busy={busy}
                            onEdit={() => {
                                setName(skill.displayName);
                                setDescription(skill.description || "");
                                setEditing(true);
                            }}
                            onCancel={() => setEditing(false)}
                            onSave={save}
                        />
                    </div>
                    <div className="kv"><span><Tlt id="admin.skill.id" /></span><span className="val">{skill.skillId}</span></div>
                    <div className="kv">
                        <label htmlFor="sn"><Tlt id="admin.skill.displayName" /></label>
                        {!editing ? <span>{skill.displayName}</span> : <input className="in w" id="sn" value={name} onChange={(event) => setName(event.target.value)} style={{ fontFamily: "Inter, sans-serif" }} />}
                    </div>
                    <div className="kv" style={{ alignItems: "flex-start" }}>
                        <label htmlFor="sd"><Tlt id="admin.skill.description" /></label>
                        {!editing ? (
                            <span style={{ maxWidth: 300, textAlign: "right" }}>{skill.description || <span className="meta">—</span>}</span>
                        ) : (
                            <textarea className="in w" id="sd" value={description} onChange={(event) => setDescription(event.target.value)} style={{ width: 300, fontFamily: "Inter, sans-serif", textAlign: "right" }} />
                        )}
                    </div>
                    <div className="kv">
                        <span><Tlt id="admin.skill.needs" /></span>
                        <span className="meta">{skill.needs.length ? skill.needs.join(" · ") : <Tlt id="admin.skill.needsNothing" />}</span>
                    </div>
                    <div className="kv">
                        <span><Tlt id={skill.requiredFor.length ? "admin.skill.requiredDefaultFor" : "admin.skill.defaultFor"} /></span>
                        <span className="role">{roles.length ? roles.join(" · ") : "—"}</span>
                    </div>
                    <span className="meta"><Tlt id="admin.skill.aboutFoot" /></span>
                </section>

                <section className="panel" aria-labelledby="us-h">
                    <div className="ph"><h2 id="us-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.skill.byVersion" data={{ count: String(skill.agents) }} /></h2></div>
                    <div
                        style={{ display: "flex", height: 10, borderRadius: 2, overflow: "hidden", background: "var(--bg-300)" }}
                        role="img"
                        aria-label={published.map((version) => `v${version.version}: ${version.agents}`).join(", ")}>
                        {published
                            .filter((version) => version.agents > 0)
                            .map((version) => (
                                <span key={version.version} style={{ width: `${(version.agents / Math.max(1, skill.agents)) * 100}%`, background: swatch(version) }} />
                            ))}
                    </div>
                    {published.map((version) => {
                        const color = swatch(version);
                        return (
                            <div key={version.version} className="kv">
                                <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                    <span style={{ width: 8, height: 8, borderRadius: 2, boxSizing: "border-box", background: color || "var(--bg-300)", border: color ? undefined : "1px solid var(--line-200)" }} />
                                    <span className="val">v{version.version}</span>
                                </span>
                                {version.agents ? (
                                    <span className="val">
                                        <Agents count={version.agents} /> · <Tlt id={version.tenants === 1 ? "admin.count.tenant" : "admin.count.tenants"} data={{ count: String(version.tenants) }} />
                                    </span>
                                ) : (
                                    <span className="val" style={{ color: "var(--ink-faint)" }}><Agents count={0} /></span>
                                )}
                            </div>
                        );
                    })}
                    {!published.length && <p className="meta" style={{ margin: 0 }}><Tlt id="admin.skill.notPublishedBody" /></p>}
                    {!!published.length && (
                        <span className="meta">
                            {skill.olderAutoUpdateOff ? (
                                <Tlt id="admin.skill.olderOff" data={{ count: String(skill.olderAutoUpdateOff) }} />
                            ) : (
                                <Tlt id="admin.skill.selfUpdate" />
                            )}
                        </span>
                    )}
                </section>
            </div>

            <section className="panel" aria-labelledby="ve-h">
                <div className="ph"><h2 id="ve-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.skill.versions" /></h2></div>
                <div style={{ overflowX: "auto" }}>
                    <table style={{ minWidth: 820 }}>
                        <thead>
                            <tr>
                                <th scope="col"><Tlt id="admin.skill.col.version" /></th>
                                <th scope="col"><Tlt id="admin.skill.col.status" /></th>
                                <th scope="col"><Tlt id="admin.skill.col.published" /></th>
                                <th scope="col"><Tlt id="admin.skill.col.changes" /></th>
                                <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.skill.col.agents" /></th>
                                <th scope="col" style={{ textAlign: "right" }}><Tlt id="admin.skill.col.tenants" /></th>
                                <th scope="col"><span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}><Tlt id="admin.skills.col.actions" /></span></th>
                            </tr>
                        </thead>
                        <tbody>
                            {skill.versions.map((version) => {
                                const draft = version.status === SkillVersionStatus.DRAFT;
                                const href = `/skills/${skill.skillId}/versions/${version.version}`;
                                return (
                                    <tr key={version.version}>
                                        <td className="mono" style={{ fontSize: 13, color: "var(--ink)" }}>v{version.version}</td>
                                        <td><VersionStatusBadge status={version.status} inUse={version.agents > 0} /></td>
                                        <td className="meta">{version.publishedAt ? formatDate(version.publishedAt) : <Tlt id="admin.skill.unpublished" />}</td>
                                        <td style={{ maxWidth: 320 }}>{version.changeNote || <span className="meta">—</span>}</td>
                                        <td className="num">{draft ? "—" : version.agents}</td>
                                        <td className="num">{draft ? "—" : version.tenants}</td>
                                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                            <a className="btn ghost" href={href} onClick={go(href)} style={{ height: 28, padding: "0 8px", fontSize: 12 }}>
                                                <Tlt id={draft ? "admin.skill.editDraft" : "admin.skill.view"} />
                                            </a>
                                            {version.status === SkillVersionStatus.CURRENT && (
                                                <button className="btn ghost" type="button" onClick={() => setDeprecating(version.version)} style={{ height: 28, padding: "0 8px", fontSize: 12 }}>
                                                    <Tlt id="admin.skill.deprecate" />
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
                <span className="meta"><Tlt id="admin.skill.versionsFoot" /></span>
            </section>

            {removing && (
                <ConfirmDialog
                    label={<Tlt id="admin.skills.removeLabel" />}
                    title={<Tlt id="admin.skills.removeTitle" data={{ id: skill.skillId }} />}
                    body={<Tlt id="admin.skills.removeBody" />}
                    confirm={<Tlt id="admin.skills.remove" />}
                    danger
                    busy={busy}
                    onConfirm={remove}
                    onClose={() => setRemoving(false)}
                />
            )}

            {deprecating !== undefined && (
                <ConfirmDialog
                    label={<Tlt id="admin.skill.deprecateLabel" />}
                    title={<Tlt id="admin.skill.deprecateTitle" data={{ id: skill.skillId, n: String(deprecating) }} />}
                    body={<Tlt id="admin.skill.deprecateBody" />}
                    confirm={<Tlt id="admin.skill.deprecate" />}
                    danger
                    busy={busy}
                    onConfirm={deprecate}
                    onClose={() => setDeprecating(undefined)}
                />
            )}
        </div>
    );
}
