import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useRef, useState } from "react";
import { Fields } from "ui";

import { AdminApi, type AdminSkillDetail, type AdminSkillVersionDetail, type AdminSkillVersionRow, formatDate, SKILL_DESCRIPTION_MAX, SkillVersionStatus } from "common";

import { AdminDialog, Agents, ConfirmDialog, useGo, VersionStatusBadge } from "../components/admin-ui";
import { notify } from "../helpers/notify";
import { Loading } from "../components/loading";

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
    const [deletingDraft, setDeletingDraft] = useState<number>();
    const [removing, setRemoving] = useState(false);
    //-- the request in flight, so only the button that sent it spins
    const [running, setRunning] = useState<"save" | "newVersion" | "deprecate" | "deleteDraft" | "remove">();
    const busy = !!running;

    //-- a published version opens in a dialog; ?version=n keeps it linkable and lets Back close it
    const viewing = Number(navigator.getQueries().version) || undefined;
    const openedHere = useRef(false);
    const [version, setVersion] = useState<AdminSkillVersionDetail>();

    useEffect(() => {
        (async () => setSkill(await getAPI(AdminApi).getSkill(skillId)))();
    }, [skillId]);

    useEffect(() => {
        setVersion(undefined);
        if (viewing) {
            (async () => setVersion(await getAPI(AdminApi).getVersion(skillId, viewing)))();
        }
    }, [skillId, viewing]);

    if (!skill) {
        return <div className="pg-admin-skill af-page"><Loading page /></div>;
    }

    const save = async () => {
        if (busy) return;
        if (!name.trim()) {
            notify({ message: getText(<Tlt id="admin.skill.nameRequired" />), kind: "error" });
            return;
        }
        if (!description.trim()) {
            notify({ message: getText(<Tlt id="admin.skill.descriptionRequired" />), kind: "error" });
            return;
        }
        setRunning("save");
        try {
            const updated = await getAPI(AdminApi).updateSkill(skill.skillId, { displayName: name.trim(), description: description.trim() });
            if (updated) {
                setSkill(updated);
                setEditing(false);
            }
        } finally {
            setRunning(undefined);
        }
    };

    const newVersion = async () => {
        if (busy) return;
        setRunning("newVersion");
        try {
            const ref = await getAPI(AdminApi).openDraft(skill.skillId);
            if (ref) {
                navigator.navigate(`/skills/${ref.skillId}/versions/${ref.version}`);
            }
        } finally {
            setRunning(undefined);
        }
    };

    const deprecate = async () => {
        if (deprecating === undefined || busy) return;
        setRunning("deprecate");
        try {
            const updated = await getAPI(AdminApi).deprecate(skill.skillId, deprecating);
            if (updated) {
                setSkill(updated);
                notify({ message: getText(<Tlt id="admin.skill.deprecated" data={{ id: skill.skillId, n: String(deprecating) }} />), kind: "ok" });
            }
            setDeprecating(undefined);
        } finally {
            setRunning(undefined);
        }
    };

    const deleteDraft = async () => {
        if (deletingDraft === undefined || busy) return;
        setRunning("deleteDraft");
        try {
            const updated = await getAPI(AdminApi).deleteDraft(skill.skillId, deletingDraft);
            if (updated) {
                setSkill(updated);
                notify({ message: getText(<Tlt id="admin.skill.draftDeleted" data={{ id: skill.skillId, n: String(deletingDraft) }} />), kind: "ok" });
            }
            setDeletingDraft(undefined);
        } finally {
            setRunning(undefined);
        }
    };

    const remove = async () => {
        if (busy) return;
        setRunning("remove");
        try {
            const result = await getAPI(AdminApi).removeSkill(skill.skillId);
            if (result) {
                notify({ message: getText(<Tlt id="admin.skills.removed" data={{ id: skill.skillId }} />), kind: "ok" });
                navigator.navigate("/skills");
            }
        } finally {
            setRunning(undefined);
        }
    };

    const openVersion = (n: number) => {
        openedHere.current = true;
        navigator.navigate(`/skills/${skill.skillId}?version=${n}`);
    };

    const closeVersion = () => {
        if (openedHere.current) {
            openedHere.current = false;
            navigator.back();
        } else {
            navigator.navigate(`/skills/${skill.skillId}`, { replace: true });
        }
    };

    const viewingRow = skill.versions.find((item) => item.version === viewing);

    //-- newest first: the adoption bar starts with the latest version on the left
    const published = skill.versions.filter((version) => version.status !== SkillVersionStatus.DRAFT).sort((a, b) => b.version - a.version);
    const text = (key: string) => getText(<Tlt id={key} />).toLowerCase();
    //-- e.g. "ENGINEER (required)"
    const roles = [
        ...skill.requiredFor.map((role) => `${role} (${text("admin.defaults.required")})`),
    ];
    const isCurrent = (version: AdminSkillVersionRow) => version.version === skill.currentVersion && version.status !== SkillVersionStatus.DRAFT;
    const canDeprecate = (version: AdminSkillVersionRow) => version.status === SkillVersionStatus.PUBLISHED && !isCurrent(version);
    //-- adoption is a statistic: one series color per version (newest first), not the status colors
    const swatch = (version: AdminSkillVersionRow) => `var(--chart-${(published.indexOf(version) % 6) + 1})`;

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
                                <Tlt id="admin.skill.current" data={{ n: String(skill.currentVersion) }} />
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
                    <button className="btn primary" type="button" onClick={newVersion} disabled={busy} aria-busy={running === "newVersion"} style={{ height: 40 }}><Tlt id="admin.skill.newVersion" /></button>
                </div>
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
                                        <td><VersionStatusBadge status={version.status} current={isCurrent(version)} /></td>
                                        <td className="meta">{version.publishedAt ? formatDate(version.publishedAt) : <Tlt id="admin.skill.unpublished" />}</td>
                                        <td style={{ maxWidth: 320 }}>{version.changeNote || <span className="meta">—</span>}</td>
                                        <td className="num">{draft ? "—" : version.agents}</td>
                                        <td className="num">{draft ? "—" : version.tenants}</td>
                                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                            {draft && !!skill.currentVersion && (
                                                <button className="btn danger" type="button" aria-haspopup="dialog" onClick={() => setDeletingDraft(version.version)} style={{ height: 28, padding: "0 8px", fontSize: 12 }}>
                                                    <Tlt id="admin.skill.deleteDraft" />
                                                </button>
                                            )}
                                            {draft ? (
                                                <a className="btn ghost" href={href} onClick={go(href)} style={{ height: 28, padding: "0 8px", fontSize: 12 }}>
                                                    <Tlt id="admin.skill.editDraft" />
                                                </a>
                                            ) : (
                                                <button className="btn ghost" type="button" aria-haspopup="dialog" onClick={() => openVersion(version.version)} style={{ height: 28, padding: "0 8px", fontSize: 12 }}>
                                                    <Tlt id="admin.skill.view" />
                                                </button>
                                            )}
                                            {canDeprecate(version) && (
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

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(360px, 100%), 1fr))", gap: 20, alignItems: "stretch" }}>
                <section className="panel" aria-labelledby="ab-h">
                    <div className="ph">
                        <h2 id="ab-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.skill.about" /></h2>
                        <button
                            className="btn ghost"
                            type="button"
                            style={{ height: 28, padding: "0 8px", fontSize: 12 }}
                            onClick={() => {
                                setName(skill.displayName);
                                setDescription(skill.description || "");
                                setEditing(true);
                            }}>
                            <Tlt id="admin.edit" />
                        </button>
                    </div>
                    <div className="kv"><span><Tlt id="admin.skill.id" /></span><span className="val">{skill.skillId}</span></div>
                    <div className="kv"><span><Tlt id="admin.skill.displayName" /></span><span>{skill.displayName}</span></div>
                    <div className="kv" style={{ alignItems: "flex-start" }}>
                        <span><Tlt id="admin.skill.description" /></span>
                        <span style={{ maxWidth: 300, textAlign: "right" }}>{skill.description || <span className="meta">—</span>}</span>
                    </div>
                    <div className="kv">
                        <span><Tlt id="admin.skill.offeredTo" /></span>
                        <span className="role">{roles.length ? roles.join(" · ") : "—"}</span>
                    </div>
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
                            {skill.requiredFor.length ? (
                                <Tlt id="admin.skill.hotfix" data={{ roles: skill.requiredFor.join(", ") }} />
                            ) : skill.olderAutoUpdateOff ? (
                                <Tlt id="admin.skill.olderOff" data={{ count: String(skill.olderAutoUpdateOff) }} />
                            ) : (
                                <Tlt id="admin.skill.selfUpdate" />
                            )}
                        </span>
                    )}
                </section>
            </div>

            {editing && (
                <AdminDialog
                    label={<Tlt id="admin.skill.about" />}
                    title={<Tlt id="admin.skill.editTitle" data={{ id: skill.skillId }} />}
                    onClose={() => setEditing(false)}
                    actions={
                        <>
                            <button className="btn ghost" type="button" onClick={() => setEditing(false)}><Tlt id="admin.cancel" /></button>
                            <button className="btn primary" type="button" onClick={save} disabled={busy} aria-busy={running === "save"}><Tlt id="admin.save" /></button>
                        </>
                    }>
                    <Fields busy={busy}>
                    <div className="f">
                        <label className="lbl" htmlFor="sn"><Tlt id="admin.skill.displayName" /></label>
                        <input className="fin" id="sn" value={name} autoFocus onChange={(event) => setName(event.target.value)} onKeyDown={(event) => event.key === "Enter" && save()} />
                    </div>
                    <div className="f">
                        <label className="lbl" htmlFor="sd"><Tlt id="admin.skill.description" /></label>
                        <input className="fin" id="sd" value={description} maxLength={SKILL_DESCRIPTION_MAX} onChange={(event) => setDescription(event.target.value)} />
                        <span className="meta"><Tlt id="admin.newSkill.descriptionHelp" /></span>
                    </div>
                    </Fields>
                    <span className="meta"><Tlt id="admin.skill.aboutFoot" /></span>
                </AdminDialog>
            )}

            {viewing && (
                <AdminDialog
                    wide
                    label={<Tlt id="admin.skill.versionLabel" />}
                    title={
                        <span style={{ display: "inline-flex", gap: 12, alignItems: "center" }}>
                            {skill.skillId} v{viewing}
                            {viewingRow && <VersionStatusBadge status={viewingRow.status} current={isCurrent(viewingRow)} />}
                        </span>
                    }
                    onClose={closeVersion}
                    actions={
                        <>
                            {viewingRow && canDeprecate(viewingRow) && (
                                <button className="btn danger" type="button" onClick={() => setDeprecating(viewingRow.version)}><Tlt id="admin.skill.deprecate" /></button>
                            )}
                            <button className="btn secondary" type="button" onClick={closeVersion}><Tlt id="admin.skill.close" /></button>
                        </>
                    }>
                    {!version ? (
                        <div style={{ display: "flex", justifyContent: "center", padding: "24px 0" }}><Loading size="sm" /></div>
                    ) : (
                        <>
                            <div>
                                <div className="kv"><span><Tlt id="admin.skill.col.published" /></span><span className="val">{version.publishedAt ? formatDate(version.publishedAt) : "—"}</span></div>
                                <div className="kv" style={{ alignItems: "flex-start" }}>
                                    <span><Tlt id="admin.skill.col.changes" /></span>
                                    <span style={{ maxWidth: 440, textAlign: "right" }}>{version.changeNote || <span className="meta">—</span>}</span>
                                </div>
                                {viewingRow && (
                                    <div className="kv">
                                        <span><Tlt id="admin.skill.col.agents" /></span>
                                        <span className="val">
                                            <Agents count={viewingRow.agents} /> · <Tlt id={viewingRow.tenants === 1 ? "admin.count.tenant" : "admin.count.tenants"} data={{ count: String(viewingRow.tenants) }} />
                                        </span>
                                    </div>
                                )}
                            </div>
                            <div className="f">
                                <span className="lbl"><Tlt id="admin.skill.instructions" /></span>
                                <pre className="mono" style={{ margin: 0, maxHeight: 420, overflow: "auto", padding: "14px 16px", background: "var(--bg-000)", border: "1px solid var(--line-100)", borderRadius: 4, fontSize: 13, lineHeight: "20px", whiteSpace: "pre-wrap", color: "var(--ink)" }}>
                                    {version.instructions || "—"}
                                </pre>
                            </div>
                        </>
                    )}
                </AdminDialog>
            )}

            {removing && (
                <ConfirmDialog
                    label={<Tlt id="admin.skills.removeLabel" />}
                    title={<Tlt id="admin.skills.removeTitle" data={{ id: skill.skillId }} />}
                    body={<Tlt id="admin.skills.removeBody" />}
                    confirm={<Tlt id="admin.skills.remove" />}
                    danger
                    busy={running === "remove"}
                    onConfirm={remove}
                    onClose={() => setRemoving(false)}
                />
            )}

            {deletingDraft !== undefined && (
                <ConfirmDialog
                    label={<Tlt id="admin.skill.deprecateLabel" />}
                    title={<Tlt id="admin.skill.deleteDraftTitle" data={{ id: skill.skillId, n: String(deletingDraft) }} />}
                    body={<Tlt id="admin.skill.deleteDraftBody" />}
                    confirm={<Tlt id="admin.skill.deleteDraft" />}
                    danger
                    busy={running === "deleteDraft"}
                    onConfirm={deleteDraft}
                    onClose={() => setDeletingDraft(undefined)}
                />
            )}

            {deprecating !== undefined && (
                <ConfirmDialog
                    label={<Tlt id="admin.skill.deprecateLabel" />}
                    title={<Tlt id="admin.skill.deprecateTitle" data={{ id: skill.skillId, n: String(deprecating) }} />}
                    body={<Tlt id="admin.skill.deprecateBody" />}
                    confirm={<Tlt id="admin.skill.deprecate" />}
                    danger
                    busy={running === "deprecate"}
                    onConfirm={deprecate}
                    onClose={() => setDeprecating(undefined)}
                />
            )}
        </div>
    );
}
