import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useMemo, useState } from "react";
import { Fields } from "ui";

import { AdminApi, type AdminSkillVersionDetail, formatDate, SkillVersionStatus } from "common";

import { lineDiff } from "../components/admin-diff";
import { useGo, VersionStatusBadge } from "../components/admin-ui";
import { notify } from "../helpers/notify";
import { Loading } from "../components/loading";

import "./admin-skill-version.css";

export default function AdminSkillVersionPage() {
    const navigator = useNavigator();
    const go = useGo();
    const { id: skillId, version: versionParam } = navigator.getParams();
    const versionNumber = Number(versionParam);
    const [detail, setDetail] = useState<AdminSkillVersionDetail>();
    const [instructions, setInstructions] = useState("");
    const [changeNote, setChangeNote] = useState("");
    //-- the request in flight, so only the button that sent it spins
    const [running, setRunning] = useState<"save" | "publish">();
    const busy = !!running;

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
        return <div className="pg-admin-skill-version af-page"><Loading page /></div>;
    }

    const draft = detail.status === SkillVersionStatus.DRAFT;
    const n = String(detail.version);
    const skillHref = `/skills/${skillId}`;
    const agentCount = (count: number) =>
        getText(<Tlt id={count === 1 ? "admin.count.agent" : "admin.count.agents"} data={{ count: String(count) }} />);
    //-- a skill some role requires: publishing is a hotfix that moves every agent with it
    const hotfix = draft && detail.requiredFor.length > 0;

    const saveDraft = async () => {
        if (busy) return;
        setRunning("save");
        try {
            const result = await getAPI(AdminApi).saveDraft(skillId, detail.version, { instructions, changeNote });
            if (result) {
                notify({ message: getText(<Tlt id="admin.version.saved" />), kind: "ok" });
                navigator.navigate(skillHref);
            }
        } finally {
            setRunning(undefined);
        }
    };

    const publish = async () => {
        if (busy) return;
        if (!instructions.trim() || !changeNote.trim()) {
            notify({
                message: getText(
                    <Tlt id={!instructions.trim() ? "admin.version.needInstructions" : "admin.version.needNote"} />,
                ),
                kind: "error",
            });
            return;
        }
        setRunning("publish");
        try {
            const ref = await getAPI(AdminApi).publish(skillId, detail.version, { instructions, changeNote });
            if (ref) {
                notify({
                    message: getText(
                        ref.movedAgents ? (
                            <Tlt id="admin.version.publishedHotfix" data={{ id: skillId, n, agents: agentCount(ref.movedAgents) }} />
                        ) : (
                            <Tlt id="admin.version.published" data={{ id: skillId, n }} />
                        ),
                    ),
                    kind: "ok",
                });
                navigator.navigate(skillHref);
            }
        } finally {
            setRunning(undefined);
        }
    };

    const plural = (count: number, one: string, other: string) => (count === 1 ? one : other);

    return (
        <div className="pg-admin-skill-version af-page">
            <div
                style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-end",
                    gap: 16,
                    flexWrap: "wrap",
                }}
            >
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl">
                        <a
                            href="/skills"
                            onClick={go("/skills")}
                            style={{ color: "var(--ink-muted)", textDecoration: "none" }}
                        >
                            <Tlt id="admin.skills.title" />
                        </a>
                        {" / "}
                        <a
                            href={skillHref}
                            onClick={go(skillHref)}
                            style={{ color: "var(--ink-muted)", textDecoration: "none" }}
                        >
                            {skillId}
                        </a>
                        {` / v${n}`}
                    </span>
                    <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                        <h1
                            className="mono"
                            style={{
                                margin: 0,
                                fontSize: 26,
                                lineHeight: "32px",
                                fontWeight: 500,
                                letterSpacing: "-0.01em",
                            }}
                        >
                            {skillId} v{n}
                        </h1>
                        <VersionStatusBadge status={detail.status} current={detail.version === detail.currentVersion} />
                    </div>
                    <p style={{ margin: 0, color: "var(--ink-muted)", maxWidth: 680 }}>
                        {draft ? (
                            detail.basedOnVersion ? (
                                <Tlt id="admin.version.startedFrom" data={{ base: String(detail.basedOnVersion) }} />
                            ) : (
                                <Tlt id="admin.version.first" />
                            )
                        ) : (
                            <Tlt id="admin.version.publishedOn" data={{ date: formatDate(detail.publishedAt) }} />
                        )}{" "}
                        <Tlt id="admin.version.immutable" />
                    </p>
                    {hotfix && (
                        <p role="note" style={{ margin: 0, color: "var(--amber)", maxWidth: 680 }}>
                            <Tlt
                                id="admin.version.hotfix"
                                data={{
                                    roles: detail.requiredFor.join(", "),
                                    n,
                                    agents: agentCount(detail.autoUpdateOn + detail.autoUpdateOff),
                                }}
                            />
                        </p>
                    )}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {draft ? (
                        <>
                            <a className="btn ghost" href={skillHref} onClick={go(skillHref)} style={{ height: 40 }}>
                                <Tlt id="admin.cancel" />
                            </a>
                            <button
                                className="btn secondary"
                                type="button"
                                onClick={saveDraft}
                                disabled={busy}
                                aria-busy={running === "save"}
                                style={{ height: 40 }}
                            >
                                <Tlt id="admin.version.saveDraft" />
                            </button>
                            <button
                                className="btn primary"
                                type="button"
                                onClick={publish}
                                disabled={busy}
                                aria-busy={running === "publish"}
                                style={{ height: 40 }}
                            >
                                <Tlt id="admin.version.publish" data={{ n }} />
                            </button>
                        </>
                    ) : (
                        <a className="btn secondary" href={skillHref} onClick={go(skillHref)} style={{ height: 40 }}>
                            <Tlt id="admin.version.back" data={{ id: skillId }} />
                        </a>
                    )}
                </div>
            </div>

            <Fields busy={busy}>
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                <section className="panel" aria-labelledby="ins-h">
                    <div className="ph">
                        <h2 id="ins-h" className="lbl" style={{ margin: 0 }}>
                            <Tlt id="admin.version.instructions" />
                        </h2>
                        {diff && (
                            <span className="meta">
                                <Tlt
                                    id="admin.version.diff"
                                    data={{
                                        added: getText(
                                            <Tlt
                                                id={plural(
                                                    diff.added,
                                                    "admin.version.lineAdded",
                                                    "admin.version.linesAdded",
                                                )}
                                                data={{ count: String(diff.added) }}
                                            />,
                                        ),
                                        removed: getText(
                                            <Tlt
                                                id={plural(
                                                    diff.removed,
                                                    "admin.version.lineRemoved",
                                                    "admin.version.linesRemoved",
                                                )}
                                                data={{ count: String(diff.removed) }}
                                            />,
                                        ),
                                        base: String(detail.basedOnVersion),
                                    }}
                                />
                            </span>
                        )}
                    </div>
                    <label
                        htmlFor="mdx"
                        style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}
                    >
                        <Tlt id="admin.version.instructionsLabel" />
                    </label>
                    <textarea
                        id="mdx"
                        spellCheck={false}
                        readOnly={!draft}
                        value={instructions}
                        onChange={(event) => setInstructions(event.target.value)}
                        style={{
                            minHeight: 340,
                            boxSizing: "border-box",
                            padding: "14px 16px",
                            background: "var(--bg-100)",
                            border: `1px solid ${draft ? "var(--line-200)" : "var(--line-100)"}`,
                            borderRadius: 4,
                            color: "var(--ink)",
                            font: '400 13px/22px "JetBrains Mono", monospace',
                            resize: "vertical",
                        }}
                    />
                </section>
                <section className="panel" aria-labelledby="ch-h">
                    <div className="ph">
                        <h2 id="ch-h" className="lbl" style={{ margin: 0 }}>
                            <Tlt id="admin.version.changeNote" />
                        </h2>
                    </div>
                    <label
                        htmlFor="cn"
                        style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}
                    >
                        <Tlt id="admin.version.changeNote.label" />
                    </label>
                    <input
                        id="cn"
                        className="in"
                        readOnly={!draft}
                        value={changeNote}
                        maxLength={512}
                        onChange={(event) => setChangeNote(event.target.value)}
                        style={{ width: "100%", textAlign: "left", fontFamily: "Inter, sans-serif", height: 40 }}
                    />
                    <span className="meta">
                        <Tlt id="admin.version.changeNote.foot" data={{ n }} />
                    </span>
                </section>
            </div>
            </Fields>
        </div>
    );
}
