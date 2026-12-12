import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Fields } from "ui";

import {
    formatDate,
    PROJECT_SECRET_NAME,
    PROJECT_SECRET_NOTE_MAX,
    PROJECT_SECRET_ROLES,
    PROJECT_SECRET_VALUE_MAX,
    ProjectSecretApi,
    type ProjectSecretInfo,
    type Role,
} from "common";

import { notify } from "../helpers/notify";
import { sealProjectSecret } from "../helpers/project-content";
import { ConfirmDialog } from "./projects-dialogs";
import { ProjectsDialog } from "./projects-common";

//-- A project's secrets (design/project-secrets-plan.md), the tenant owner's: a name its agents use as an environment
//-- variable, the roles that read it (the secretary always does), and a value sealed here that is never shown again.

const footer = { display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 14, borderTop: "1px solid var(--line-100)" } as const;
const mono = { fontFamily: '"JetBrains Mono", monospace', fontSize: 13 } as const;

type Dialog = { kind: "save"; item?: ProjectSecretInfo } | { kind: "remove"; item: ProjectSecretInfo };

const rolesText = (roles: Role[]) => roles.map((role) => getText(<Tlt id={`projects.secrets.role.${role}`} />)).join(", ");

export function ProjectSecrets({ projectId }: { projectId: string }) {
    const [secrets, setSecrets] = useState<ProjectSecretInfo[]>();
    const [dialog, setDialog] = useState<Dialog>();

    useEffect(() => {
        getAPI(ProjectSecretApi).list(projectId).then((response) => setSecrets(response?.secrets || []), () => setSecrets([]));
    }, [projectId]);

    const saved = (item: ProjectSecretInfo) => {
        setSecrets((list) => [...(list || []).filter((other) => other.id !== item.id), item].sort((a, b) => a.name.localeCompare(b.name)));
        setDialog(undefined);
    };

    const remove = async (item: ProjectSecretInfo) => {
        const response = await getAPI(ProjectSecretApi).remove(projectId, item.id);
        setSecrets(response?.secrets || []);
        setDialog(undefined);
        notify({ message: getText(<Tlt id="projects.secrets.removed" data={{ name: item.name }} />), kind: "ok" });
    };

    return (
        <section className="panel" aria-labelledby="ps1">
            <div className="ph">
                <h2 id="ps1" className="lbl" style={{ margin: 0 }}><Tlt id="projects.secrets.title" /></h2>
                <button className="btn secondary" type="button" aria-haspopup="dialog" onClick={() => setDialog({ kind: "save" })}><Tlt id="projects.secrets.add" /></button>
            </div>
            <p className="help" style={{ margin: 0 }}><Tlt id="projects.secrets.help" /></p>
            {secrets && !secrets.length && <p className="meta" style={{ margin: 0 }}><Tlt id="projects.secrets.empty" /></p>}
            {secrets?.map((item) => (
                <div key={item.id} className="kv" style={{ gap: 14, flexWrap: "wrap" }} data-testid="project-secret">
                    <span style={{ display: "flex", flexDirection: "column", flex: "1 1 260px", minWidth: 0 }}>
                        <span className="mono" style={{ fontSize: 13, color: "var(--ink)" }}>{item.name}</span>
                        {item.note && <span className="meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.note}</span>}
                    </span>
                    <span className="meta"><Tlt id="projects.secrets.readBy" data={{ roles: rolesText(item.roles) }} /></span>
                    <span className="meta">
                        <Tlt id={item.updatedByAgent ? "projects.secrets.setByAgent" : "projects.secrets.setByOwner"} data={{ name: item.updatedByAgent || "", date: formatDate(item.updatedAt) }} />
                    </span>
                    <button className="btn ghost" type="button" onClick={() => setDialog({ kind: "save", item })}><Tlt id="projects.edit" /></button>
                    <button className="btn danger" type="button" aria-label={getText(<Tlt id="projects.removeNamed" data={{ name: item.name }} />)} onClick={() => setDialog({ kind: "remove", item })}><Tlt id="projects.remove" /></button>
                </div>
            ))}

            {dialog?.kind === "save" && <SecretDialog projectId={projectId} item={dialog.item} taken={(secrets || []).map((secret) => secret.name)} onClose={() => setDialog(undefined)} onDone={saved} />}
            {dialog?.kind === "remove" && (
                <ConfirmDialog
                    label={<Tlt id="projects.secrets.title" />}
                    title={<Tlt id="projects.secrets.removeTitle" data={{ name: dialog.item.name }} />}
                    body={<Tlt id="projects.secrets.removeBody" />}
                    confirm={<Tlt id="projects.remove" />}
                    onConfirm={() => remove(dialog.item)}
                    onClose={() => setDialog(undefined)}
                />
            )}
        </section>
    );
}

function SecretDialog({ projectId, item, taken, onClose, onDone }: { projectId: string; item?: ProjectSecretInfo; taken: string[]; onClose: () => void; onDone: (item: ProjectSecretInfo) => void }) {
    const [name, setName] = useState(item?.name || "");
    const [value, setValue] = useState("");
    const [note, setNote] = useState(item?.note || "");
    const [roles, setRoles] = useState<Role[]>(item?.roles || [...PROJECT_SECRET_ROLES]);
    const [saving, setSaving] = useState(false);

    const nameError = item || !name ? undefined : !PROJECT_SECRET_NAME.test(name) ? "projects.secrets.nameInvalid" : taken.includes(name) ? "projects.secrets.nameTaken" : undefined;
    //-- fewer readers than before: those who had it keep it until the value is replaced
    const narrowed = !!item && item.roles.some((role) => !roles.includes(role)) && !value;
    const ready = !!name && !nameError && roles.length > 0 && (!!item || !!value);

    const toggle = (role: Role, on: boolean) => setRoles(PROJECT_SECRET_ROLES.filter((other) => (other === role ? on : roles.includes(other))));

    const save = async () => {
        if (!ready || saving) return;
        setSaving(true);
        try {
            const body = { name, roles, ...(note.trim() && { note: note.trim() }), ...(value && { value: await sealProjectSecret(projectId, name, value) }) };
            const api = getAPI(ProjectSecretApi);
            const result = item ? await api.update(projectId, item.id, body) : await api.add(projectId, body);
            if (!result) return;
            notify({ message: getText(<Tlt id={item ? "projects.secrets.changed" : "projects.secrets.added"} data={{ name }} />), kind: "ok" });
            onDone(result);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="psd-h" width={520} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="projects.secrets.title" /></span>
                <h2 id="psd-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                    {item ? <Tlt id="projects.secrets.editTitle" data={{ name: item.name }} /> : <Tlt id="projects.secrets.addTitle" />}
                </h2>
            </div>
            <Fields busy={saving}>
                <div className="f">
                    <label className="lbl" htmlFor="psd-name"><Tlt id="projects.secrets.name" /></label>
                    <input
                        className="fin"
                        id="psd-name"
                        value={name}
                        disabled={!!item}
                        maxLength={64}
                        autoFocus={!item}
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={!!nameError}
                        aria-describedby="psd-name-help"
                        placeholder="MONGO_URI"
                        onChange={(event) => setName(event.target.value.toUpperCase())}
                        style={mono}
                    />
                    <span className="help" id="psd-name-help" style={nameError ? { color: "var(--danger)" } : undefined}>
                        <Tlt id={nameError || (item ? "projects.secrets.nameFixed" : "projects.secrets.nameHelp")} />
                    </span>
                </div>
                <div className="f">
                    <label className="lbl" htmlFor="psd-value"><Tlt id="projects.secrets.value" /></label>
                    <textarea
                        className="fin secret-value"
                        id="psd-value"
                        value={value}
                        maxLength={PROJECT_SECRET_VALUE_MAX}
                        autoFocus={!!item}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={item ? getText(<Tlt id="projects.secrets.valueKeep" />) : ""}
                        onChange={(event) => setValue(event.target.value)}
                        style={{ ...mono, height: 88, padding: "10px 12px", resize: "vertical" }}
                    />
                    <span className="help"><Tlt id="projects.secrets.valueHelp" /></span>
                </div>
                <div className="f">
                    <label className="lbl" htmlFor="psd-note"><Tlt id="projects.secrets.note" /></label>
                    <input className="fin" id="psd-note" value={note} maxLength={PROJECT_SECRET_NOTE_MAX} onChange={(event) => setNote(event.target.value)} placeholder={getText(<Tlt id="projects.secrets.notePlaceholder" />)} />
                </div>
                <fieldset className="f" style={{ border: 0, padding: 0, margin: 0 }}>
                    <legend className="lbl" style={{ padding: 0, marginBottom: 6 }}><Tlt id="projects.secrets.readableBy" /></legend>
                    <div style={{ display: "flex", gap: 20 }}>
                        {PROJECT_SECRET_ROLES.map((role) => (
                            <label key={role} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, color: "var(--ink)", cursor: "pointer" }}>
                                <input type="checkbox" checked={roles.includes(role)} onChange={(event) => toggle(role, event.target.checked)} style={{ accentColor: "var(--signal)" }} />
                                <Tlt id={`projects.secrets.role.${role}`} />
                            </label>
                        ))}
                    </div>
                    <span className="help" style={!roles.length ? { color: "var(--danger)" } : undefined}>
                        <Tlt id={roles.length ? "projects.secrets.readableHelp" : "projects.secrets.rolesNeeded"} />
                    </span>
                    {narrowed && <span className="help" style={{ color: "var(--warn, var(--ink))" }}><Tlt id="projects.secrets.narrowed" /></span>}
                </fieldset>
            </Fields>
            <div style={footer}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="projects.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!ready || saving} aria-busy={saving}><Tlt id={item ? "projects.save" : "projects.secrets.addButton"} /></button>
            </div>
        </ProjectsDialog>
    );
}
