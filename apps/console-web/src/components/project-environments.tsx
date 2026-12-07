import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";

import { type Envelope, PRODUCTION_ENVIRONMENT, ProjectApi, type ProjectDetail, type ProjectEnvironmentInfo, PROJECT_ENVIRONMENT_NAME, PROJECT_ENVIRONMENTS_MAX } from "common";

import { openEnvironmentUrl, sealEnvironmentUrl } from "../helpers/project-content";

//-- Where a project is deployed (docs/agent-git-access-plan.md §3.2): each environment's URL sealed here, bound to its
//-- name, and whether the PM may acceptance-test it. Only the tenant owner edits the list here.

interface Row {
    name: string;
    url: string;
    pmMayTest: boolean;
    //-- as stored: kept as is when neither the name nor the URL changed (also when the URL can't be opened here)
    stored?: { name: string; url?: string; envelope: Envelope };
}

const isUrl = (value: string) => {
    try {
        return ["http:", "https:"].includes(new URL(value).protocol);
    } catch {
        return false;
    }
};

const unchanged = (row: Row) => !!row.stored && row.stored.name === row.name.trim() && (row.stored.url === undefined ? !row.url : row.stored.url === row.url.trim());
const valid = (row: Row) => PROJECT_ENVIRONMENT_NAME.test(row.name.trim()) && (unchanged(row) || isUrl(row.url.trim()));

export function ProjectEnvironments({ projectId, environments, owner, onSaved }: { projectId: string; environments: ProjectEnvironmentInfo[]; owner: boolean; onSaved: (detail: ProjectDetail) => Promise<void> }) {
    const [rows, setRows] = useState<Row[]>([]);
    const [draft, setDraft] = useState<Row[]>();
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        void (async () => {
            const opened = await Promise.all(environments.map(async (item) => ({ item, url: await openEnvironmentUrl(projectId, item.name, item.url) })));
            setRows(opened.map(({ item, url }) => ({ name: item.name, url: url || "", pmMayTest: item.pmMayTest, stored: { name: item.name, url, envelope: item.url } })));
        })();
    }, [projectId, environments]);

    const edit = () => setDraft(rows);
    //-- the usual two first: staging (the PM tests it), then production (it doesn't until the tenant owner allows it)
    const add = () => {
        if (!draft) return;
        const taken = new Set(draft.map((row) => row.name.trim()));
        const next = !taken.has("staging") ? { name: "staging", url: "", pmMayTest: true } : !taken.has(PRODUCTION_ENVIRONMENT) ? { name: PRODUCTION_ENVIRONMENT, url: "", pmMayTest: false } : { name: "", url: "", pmMayTest: false };
        setDraft([...draft, next]);
    };
    const change = (index: number, patch: Partial<Row>) => setDraft(draft?.map((row, at) => (at === index ? { ...row, ...patch } : row)));
    const names = draft?.map((row) => row.name.trim()) || [];
    const duplicate = new Set(names).size !== names.length;
    const ready = !!draft && draft.every(valid) && !duplicate;
    //-- said once something wrong is typed, not for rows still empty
    const wrong = duplicate || !!draft?.some((row) => (row.name.trim() && !PROJECT_ENVIRONMENT_NAME.test(row.name.trim())) || (row.url.trim() && !unchanged(row) && !isUrl(row.url.trim())));

    const save = async () => {
        if (!draft || !ready || saving) return;
        setSaving(true);
        try {
            const environments = await Promise.all(
                draft.map(async (row) => {
                    const name = row.name.trim();
                    const url = unchanged(row) && row.stored ? row.stored.envelope : await sealEnvironmentUrl(projectId, name, row.url.trim());
                    return { name, url, pmMayTest: row.pmMayTest };
                }),
            );
            const detail = await getAPI(ProjectApi).setEnvironments(projectId, { environments });
            if (detail) {
                await onSaved(detail);
                setDraft(undefined);
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <section className="panel" aria-labelledby="s-env">
            <div className="ph">
                <h2 id="s-env" className="lbl" style={{ margin: 0 }}><Tlt id="projects.env.title" /></h2>
                {owner &&
                    (!draft ? (
                        <button className="btn ghost" type="button" onClick={edit}><Tlt id="projects.edit" /></button>
                    ) : (
                        <div style={{ display: "flex", gap: 8 }}>
                            {draft.length < PROJECT_ENVIRONMENTS_MAX && <button className="btn ghost" type="button" onClick={add}><Tlt id="projects.env.add" /></button>}
                            <button className="btn ghost" type="button" onClick={() => setDraft(undefined)}><Tlt id="projects.cancel" /></button>
                            <button className="btn primary" type="button" onClick={save} disabled={!ready || saving}><Tlt id="projects.save" /></button>
                        </div>
                    ))}
            </div>
            {!(draft || rows).length && <p className="meta" style={{ margin: 0 }}><Tlt id="projects.env.empty" /></p>}
            {!draft &&
                rows.map((row) => (
                    <div key={row.name} className="kv" style={{ gap: 14, flexWrap: "wrap" }}>
                        <span style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: "1 1 260px" }}>
                            <span className="mono" style={{ fontSize: 13, color: "var(--ink)" }}>{row.name}</span>
                            <span className="meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.stored?.url ?? <Tlt id="projects.unreadable" />}</span>
                        </span>
                        <span className="meta"><Tlt id={row.pmMayTest ? "projects.env.pmTests" : "projects.env.pmDoesNotTest"} /></span>
                    </div>
                ))}
            {draft?.map((row, index) => (
                <div key={index} className="kv" style={{ gap: 10, flexWrap: "wrap" }}>
                    <input className="in mono" aria-label={getText(<Tlt id="projects.env.name" />)} placeholder="staging" value={row.name} maxLength={32} onChange={(event) => change(index, { name: event.target.value.toLowerCase() })} style={{ width: 140 }} />
                    <input className="in mono" aria-label={getText(<Tlt id="projects.env.url" />)} placeholder="https://" value={row.url} onChange={(event) => change(index, { url: event.target.value })} style={{ flex: "1 1 240px" }} />
                    <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                        <input type="checkbox" checked={row.pmMayTest} onChange={(event) => change(index, { pmMayTest: event.target.checked })} style={{ accentColor: "var(--signal)" }} />
                        <Tlt id="projects.env.pmMayTest" />
                    </label>
                    <button className="btn ghost" type="button" onClick={() => setDraft(draft.filter((_, at) => at !== index))}><Tlt id="projects.remove" /></button>
                </div>
            ))}
            {wrong && <p className="help" style={{ margin: 0, color: "var(--danger)" }}><Tlt id="projects.env.invalid" /></p>}
        </section>
    );
}
