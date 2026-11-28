import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useMemo, useState } from "react";

import { AdminApi, type AdminSkillVersionDetail, formatDate, SkillVersionStatus } from "common";

import { lineDiff } from "../components/admin-diff";
import { Agents, useGo, VersionStatusBadge } from "../components/admin-ui";
import { notify } from "../helpers/notify";

import "./admin-skill-version.css";

export default function AdminSkillVersionPage() {
    const navigator = useNavigator();
    const go = useGo();
    const { id: skillId, version: versionParam } = navigator.getParams();
    const versionNumber = Number(versionParam);
    const [detail, setDetail] = useState<AdminSkillVersionDetail>();
    const [instructions, setInstructions] = useState("");
    const [changeNote, setChangeNote] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        (async () => {
            const result = await getAPI(AdminApi).getVersion(skillId, versionNumber);
            if (result) {
                setDetail(result);
                setInstructions(result.instructions || "");
                setChangeNote(result.changeNote || "");
            }
        })();
    }, [skillId, versionNumber]);

    const diff = useMemo(
        () => (detail?.basedOnVersion ? lineDiff(detail.baseInstructions || "", instructions) : undefined),
        [detail, instructions],
    );

    if (!detail) {
        return <div className="pg-admin-skill-version af-page" />;
    }

    const draft = detail.status === SkillVersionStatus.DRAFT;
    const n = String(detail.version);
    const skillHref = `/skills/${skillId}`;

    const saveDraft = async () => {
        setBusy(true);
        try {
            const result = await getAPI(AdminApi).saveDraft(skillId, detail.version, { instructions, changeNote });
            if (result) {
                notify({ message: getText(<Tlt id="admin.version.saved" />), kind: "ok" });
                navigator.navigate(skillHref);
            }
        } finally {
            setBusy(false);
        }
    };

    const publish = async () => {
        if (!instructions.trim() || !changeNote.trim()) {
            notify({ message: getText(<Tlt id={!instructions.trim() ? "admin.version.needInstructions" : "admin.version.needNote"} />), kind: "error" });
            return;
        }
        setBusy(true);
        try {
            const ref = await getAPI(AdminApi).publish(skillId, detail.version, { instructions, changeNote });
            if (ref) {
                notify({ message: getText(<Tlt id="admin.version.published" data={{ id: skillId, n }} />), kind: "ok" });
                navigator.navigate(skillHref);
            }
        } finally {
            setBusy(false);
        }
    };

    const plural = (count: number, one: string, other: string) => (count === 1 ? one : other);

    return (
        <div className="pg-admin-skill-version af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl">
                    <a href="/skills" onClick={go("/skills")} style={{ color: "var(--ink-muted)", textDecoration: "none" }}><Tlt id="admin.skills.title" /></a>
                    {" / "}
                    <a href={skillHref} onClick={go(skillHref)} style={{ color: "var(--ink-muted)", textDecoration: "none" }}>{skillId}</a>
                    {` / v${n}`}
                </span>
                <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}>{skillId} v{n}</h1>
                    <VersionStatusBadge status={detail.status} />
                </div>
                <p style={{ margin: 0, color: "var(--ink-muted)", maxWidth: 680 }}>
                    {draft ? (
                        detail.basedOnVersion ? <Tlt id="admin.version.startedFrom" data={{ base: String(detail.basedOnVersion) }} /> : <Tlt id="admin.version.first" />
                    ) : (
                        <Tlt id="admin.version.publishedOn" data={{ date: formatDate(detail.publishedAt) }} />
                    )}
                    {" "}
                    <Tlt id="admin.version.immutable" />
                </p>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start" }}>
                <div style={{ flex: "999 1 560px", minWidth: 0, display: "flex", flexDirection: "column", gap: 20 }}>
                    <section className="panel" aria-labelledby="ins-h">
                        <div className="ph">
                            <h2 id="ins-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.version.instructions" /></h2>
                            {diff && (
                                <span className="meta">
                                    <Tlt
                                        id="admin.version.diff"
                                        data={{
                                            added: getText(<Tlt id={plural(diff.added, "admin.version.lineAdded", "admin.version.linesAdded")} data={{ count: String(diff.added) }} />),
                                            removed: getText(<Tlt id={plural(diff.removed, "admin.version.lineRemoved", "admin.version.linesRemoved")} data={{ count: String(diff.removed) }} />),
                                            base: String(detail.basedOnVersion),
                                        }}
                                    />
                                </span>
                            )}
                        </div>
                        <label htmlFor="mdx" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}><Tlt id="admin.version.instructionsLabel" /></label>
                        <textarea
                            id="mdx"
                            spellCheck={false}
                            readOnly={!draft}
                            value={instructions}
                            onChange={(event) => setInstructions(event.target.value)}
                            style={{ minHeight: 340, boxSizing: "border-box", padding: "14px 16px", background: "var(--bg-100)", border: `1px solid ${draft ? "var(--line-200)" : "var(--line-100)"}`, borderRadius: 4, color: "var(--ink)", font: '400 13px/22px "JetBrains Mono", monospace', resize: "vertical" }}
                        />
                    </section>
                    <section className="panel" aria-labelledby="ch-h">
                        <div className="ph"><h2 id="ch-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.version.changeNote" /></h2></div>
                        <label htmlFor="cn" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}><Tlt id="admin.version.changeNote.label" /></label>
                        <input
                            id="cn"
                            className="in"
                            readOnly={!draft}
                            value={changeNote}
                            maxLength={512}
                            onChange={(event) => setChangeNote(event.target.value)}
                            style={{ width: "100%", textAlign: "left", fontFamily: "Inter, sans-serif", height: 40 }}
                        />
                        <span className="meta"><Tlt id="admin.version.changeNote.foot" data={{ n }} /></span>
                    </section>
                </div>

                <aside style={{ flex: "1 1 320px", minWidth: 0, display: "flex", flexDirection: "column", gap: 20 }}>
                    {draft ? (
                        <>
                            <section className="panel" aria-labelledby="ro-h">
                                <div className="ph"><h2 id="ro-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.version.after" /></h2></div>
                                <p style={{ margin: 0, fontSize: 13, lineHeight: "20px", color: "var(--ink-muted)" }}>
                                    {detail.currentVersion ? (
                                        <Tlt id="admin.version.afterBody" data={{ n, current: String(detail.currentVersion) }} />
                                    ) : (
                                        <Tlt id="admin.version.afterBodyFirst" data={{ n }} />
                                    )}
                                </p>
                                <div className="kv">
                                    <span><Tlt id="admin.version.autoOn" /></span>
                                    <span className="val" style={detail.autoUpdateOn ? { color: "var(--signal-text)" } : undefined}>
                                        <Agents count={detail.autoUpdateOn} /> · <Tlt id="admin.version.nextSession" />
                                    </span>
                                </div>
                                <div className="kv">
                                    <span><Tlt id="admin.version.autoOff" /></span>
                                    <span className="val"><Agents count={detail.autoUpdateOff} /> · <Tlt id="admin.version.seeAvailable" data={{ n }} /></span>
                                </div>
                                <div className="kv"><span><Tlt id="admin.version.newHires" /></span><span className="val"><Tlt id="admin.version.startOn" data={{ n }} /></span></div>
                            </section>
                            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
                                <a className="btn ghost" href={skillHref} onClick={go(skillHref)} style={{ height: 40 }}><Tlt id="admin.cancel" /></a>
                                <button className="btn secondary" type="button" onClick={saveDraft} disabled={busy} style={{ height: 40 }}><Tlt id="admin.version.saveDraft" /></button>
                                <button className="btn primary" type="button" onClick={publish} disabled={busy} style={{ height: 40 }}><Tlt id="admin.version.publish" data={{ n }} /></button>
                            </div>
                        </>
                    ) : (
                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                            <a className="btn secondary" href={skillHref} onClick={go(skillHref)} style={{ height: 40 }}><Tlt id="admin.version.back" data={{ id: skillId }} /></a>
                        </div>
                    )}
                </aside>
            </div>
        </div>
    );
}
