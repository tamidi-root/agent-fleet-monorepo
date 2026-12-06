import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";

import {
    AgentGitApi,
    type AgentGitKeyInfo,
    type AgentDetail,
    type AgentIdentity,
    type AgentIdentityInfo,
    ConnectorApi,
    type ConnectorInfo,
    ConnectorKind,
    ConnectorStatus,
    generateSshKeyPair,
    GIT_KINDS,
    ProjectApi,
    randomBytes,
    toBase64Url,
    type UpdateAgentGitKeyBody,
} from "common";

import { notify } from "../helpers/notify";
import { sealAgentGitKey, sealAgentIdentity } from "../helpers/project-content";
import { ConnectorIcon } from "./connector-icon";
import { ProjectsDialog } from "./projects-common";
import { ConfirmDialog } from "./projects-dialogs";

//-- An agent's access to the company's code hosts (docs/agent-git-access-plan.md §1). An engineer: one SSH key, made
//-- in the tenant owner's browser, its private half sealed here for the company key (key sync adds the agent's), its
//-- public half added by the tenant owner to their own GitHub / Azure DevOps account. A PM: its own GitHub App or
//-- Entra service principal per code host connector, sealed the same way and never read back.

type Host = ConnectorKind.GITHUB | ConnectorKind.AZURE_DEVOPS;
const HOSTS: Host[] = [ConnectorKind.GITHUB, ConnectorKind.AZURE_DEVOPS];
const ADDED: Record<Host, "addedGithub" | "addedAzure"> = { [ConnectorKind.GITHUB]: "addedGithub", [ConnectorKind.AZURE_DEVOPS]: "addedAzure" };
const isHost = (kind?: ConnectorKind): kind is Host => kind === ConnectorKind.GITHUB || kind === ConnectorKind.AZURE_DEVOPS;

const newRef = () => toBase64Url(randomBytes(16)).slice(0, 22);
const mono = { fontFamily: '"JetBrains Mono", monospace', fontSize: 12 } as const;

//-- the code hosts an agent's projects use (as PM or engineer)
const useProjectHosts = (agentId: string) => {
    const [connectorIds, setConnectorIds] = useState<string[]>();
    const [kinds, setKinds] = useState<Host[]>();
    useEffect(() => {
        void (async () => {
            const projects = ((await getAPI(ProjectApi).listProjects())?.projects || []).filter((project) => project.pm?.id === agentId || project.engineers.some((engineer) => engineer.id === agentId));
            const codes = projects.flatMap((project) => (project.code && isHost(project.code.kind) ? [project.code] : []));
            setConnectorIds([...new Set(codes.map((code) => code.connectorId))]);
            setKinds(HOSTS.filter((host) => codes.some((code) => code.kind === host)));
        })();
    }, [agentId]);
    return { connectorIds, kinds };
};

export function AgentGitKey({ agent, owner }: { agent: AgentDetail; owner: boolean }) {
    const [key, setKey] = useState<AgentGitKeyInfo | null>();
    const [busy, setBusy] = useState(false);
    const [confirming, setConfirming] = useState<"replace" | "remove">();
    const { kinds } = useProjectHosts(agent.id);
    //-- where to add it: the hosts its projects use, both when none does yet
    const hosts = kinds?.length ? kinds : HOSTS;

    useEffect(() => {
        void (async () => setKey((await getAPI(AgentGitApi).getGitKey(agent.id))?.key ?? null))();
    }, [agent.id]);

    const make = async () => {
        setBusy(true);
        try {
            const pair = await generateSshKeyPair(agent.name.replace(/\s+/g, "-"));
            const ref = newRef();
            const saved = await getAPI(AgentGitApi).setGitKey(agent.id, { ref, publicKey: pair.publicKey, privateKey: await sealAgentGitKey(agent.id, ref, { privateKey: pair.privateKeyPem }) });
            if (saved) setKey(saved);
        } finally {
            setBusy(false);
            setConfirming(undefined);
        }
    };

    const update = async (body: UpdateAgentGitKeyBody) => {
        const saved = await getAPI(AgentGitApi).updateGitKey(agent.id, body);
        if (saved) setKey(saved);
    };

    const remove = async () => {
        const result = await getAPI(AgentGitApi).removeGitKey(agent.id);
        if (result) setKey(null);
        setConfirming(undefined);
    };

    const copy = async () => {
        if (!key) return;
        await navigator.clipboard.writeText(key.publicKey);
        notify({ message: getText(<Tlt id="team.detail.git.copied" />), kind: "ok" });
    };

    return (
        <section className="card" aria-labelledby="g-git">
            <div className="ch">
                <h2 id="g-git" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.git.title" /></h2>
                {owner && key !== undefined && (
                    <div style={{ display: "flex", gap: 8 }}>
                        {key ? (
                            <>
                                <button className="btn ghost sm" type="button" onClick={() => setConfirming("replace")} disabled={busy}><Tlt id="team.detail.git.makeNew" /></button>
                                <button className="btn ghost sm" type="button" onClick={() => setConfirming("remove")}><Tlt id="team.detail.comms.remove" /></button>
                            </>
                        ) : (
                            <button className="btn secondary sm" type="button" onClick={make} disabled={busy}><Tlt id={busy ? "team.detail.git.making" : "team.detail.git.make"} /></button>
                        )}
                    </div>
                )}
            </div>
            {key === null && <span className="help"><Tlt id="team.detail.git.none" data={{ name: agent.name }} /></span>}
            {key && (
                <>
                    <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                        <pre className="code" style={{ ...mono, flex: 1, margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{key.publicKey}</pre>
                        <button className="btn ghost sm" type="button" onClick={copy}><Tlt id="team.detail.git.copy" /></button>
                    </div>
                    {key.toRemove && <span className="help" style={{ color: "var(--danger)" }}><Tlt id="team.detail.git.toRemove" /></span>}
                    {hosts.map((host) => (
                        <div className="row" key={host}>
                            <span className="ico" aria-hidden="true"><ConnectorIcon kind={host} size={18} /></span>
                            <span style={{ flex: "1 1 240px" }}><Tlt id={`team.detail.git.where.${host}`} data={{ name: agent.name }} /></span>
                            {owner ? (
                                <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                                    <input type="checkbox" checked={key[ADDED[host]]} onChange={(event) => update({ [ADDED[host]]: event.target.checked })} style={{ accentColor: "var(--signal)" }} />
                                    <Tlt id="team.detail.git.added" />
                                </label>
                            ) : (
                                <span className={`b ${key[ADDED[host]] ? "okb" : "pend"}`}><span className="d" /><Tlt id={key[ADDED[host]] ? "team.detail.git.added" : "team.detail.git.notAdded"} /></span>
                            )}
                        </div>
                    ))}
                    {key.previousPublicKey && (
                        <div className="row">
                            <span className="help" style={{ flex: "1 1 240px", color: "var(--danger)" }}>
                                <Tlt id="team.detail.git.removeOld" /> <span style={mono}>…{key.previousPublicKey.split(" ")[1]?.slice(-16)}</span>
                            </span>
                            {owner && <button className="btn ghost sm" type="button" onClick={() => update({ previousRemoved: true })}><Tlt id="team.detail.git.done" /></button>}
                        </div>
                    )}
                </>
            )}
            {confirming && (
                <ConfirmDialog
                    label={<Tlt id="team.detail.git.title" />}
                    title={<Tlt id={confirming === "replace" ? "team.detail.git.replaceTitle" : "team.detail.git.removeTitle"} />}
                    body={<Tlt id={confirming === "replace" ? "team.detail.git.replaceBody" : "team.detail.git.removeBody"} data={{ name: agent.name }} />}
                    confirm={<Tlt id={confirming === "replace" ? "team.detail.git.makeNew" : "team.detail.comms.remove"} />}
                    onConfirm={confirming === "replace" ? make : remove}
                    onClose={() => setConfirming(undefined)}
                />
            )}
        </section>
    );
}

const IDENTITY_FIELDS: Record<Host, string[]> = {
    [ConnectorKind.GITHUB]: ["appId", "privateKey", "installationId"],
    [ConnectorKind.AZURE_DEVOPS]: ["tenantId", "clientId", "clientSecret"],
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID: Record<string, (value: string) => boolean> = {
    appId: (value) => /^\d+$/.test(value),
    installationId: (value) => /^\d+$/.test(value),
    privateKey: (value) => /^-----BEGIN (RSA )?PRIVATE KEY-----[\s\S]+-----END (RSA )?PRIVATE KEY-----$/.test(value),
    tenantId: (value) => UUID.test(value),
    clientId: (value) => UUID.test(value),
    clientSecret: (value) => value.length > 0,
};

const identityOf = (host: Host, values: Record<string, string>): AgentIdentity =>
    host === ConnectorKind.GITHUB
        ? { appId: values.appId, privateKey: values.privateKey, installationId: values.installationId }
        : { tenantId: values.tenantId, clientId: values.clientId, clientSecret: values.clientSecret };

export function AgentIdentities({ agent, owner }: { agent: AgentDetail; owner: boolean }) {
    const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
    const [identities, setIdentities] = useState<AgentIdentityInfo[]>();
    const [editing, setEditing] = useState<ConnectorInfo>();
    const [removing, setRemoving] = useState<ConnectorInfo>();
    const { connectorIds } = useProjectHosts(agent.id);

    useEffect(() => {
        void (async () => {
            const [listed, mine] = await Promise.all([getAPI(ConnectorApi).list(), getAPI(AgentGitApi).listIdentities(agent.id)]);
            setConnectors((listed?.connectors || []).filter((connector) => GIT_KINDS.includes(connector.kind) && connector.status !== ConnectorStatus.REMOVED));
            setIdentities(mine?.identities || []);
        })();
    }, [agent.id]);

    //-- the code hosts its projects use, and any it already has an identity on
    const shown = connectors.filter((connector) => connectorIds?.includes(connector.id) || identities?.some((item) => item.connectorId === connector.id));
    const isSet = (connector: ConnectorInfo) => !!identities?.some((item) => item.connectorId === connector.id);

    const remove = async () => {
        if (!removing) return;
        const result = await getAPI(AgentGitApi).removeIdentity(agent.id, removing.id);
        if (result) setIdentities(result.identities);
        setRemoving(undefined);
    };

    return (
        <section className="card" aria-labelledby="g-identity">
            <div className="ch"><h2 id="g-identity" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.identity.title" /></h2></div>
            {connectorIds && identities && !shown.length && <span className="help"><Tlt id="team.detail.identity.none" data={{ name: agent.name }} /></span>}
            {shown.map((connector) => (
                <div className="row" key={connector.id}>
                    <span className="ico" aria-hidden="true"><ConnectorIcon kind={connector.kind} size={18} /></span>
                    <div style={{ flex: "1 1 240px" }}>
                        <div style={{ fontWeight: 600 }}>{connector.name}</div>
                        <div className="meta"><Tlt id={`team.detail.identity.kind.${connector.kind}`} /></div>
                    </div>
                    <span className={`b ${isSet(connector) ? "okb" : "pend"}`}><span className="d" /><Tlt id={isSet(connector) ? "team.detail.identity.set" : "team.detail.identity.notSet"} /></span>
                    {owner && (
                        <div style={{ display: "flex", gap: 8 }}>
                            <button className="btn ghost sm" type="button" onClick={() => setEditing(connector)}><Tlt id={isSet(connector) ? "team.detail.identity.replace" : "team.detail.identity.setUp"} /></button>
                            {isSet(connector) && <button className="btn ghost sm" type="button" onClick={() => setRemoving(connector)}><Tlt id="team.detail.comms.remove" /></button>}
                        </div>
                    )}
                </div>
            ))}
            {editing && isHost(editing.kind) && (
                <IdentityDialog
                    agent={agent}
                    connector={editing}
                    host={editing.kind}
                    onClose={() => setEditing(undefined)}
                    onDone={(next) => {
                        setIdentities(next);
                        setEditing(undefined);
                    }}
                />
            )}
            {removing && (
                <ConfirmDialog
                    label={<Tlt id="team.detail.identity.title" />}
                    title={<Tlt id="team.detail.identity.removeTitle" data={{ connector: removing.name }} />}
                    body={<Tlt id="team.detail.identity.removeBody" data={{ name: agent.name, connector: removing.name }} />}
                    confirm={<Tlt id="team.detail.comms.remove" />}
                    onConfirm={remove}
                    onClose={() => setRemoving(undefined)}
                />
            )}
        </section>
    );
}

function IdentityDialog({ agent, connector, host, onClose, onDone }: { agent: AgentDetail; connector: ConnectorInfo; host: Host; onClose: () => void; onDone: (identities: AgentIdentityInfo[]) => void }) {
    const [values, setValues] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const fields = IDENTITY_FIELDS[host];
    const value = (field: string) => (values[field] || "").trim();
    const ready = fields.every((field) => VALID[field]!(value(field)));

    const save = async () => {
        if (!ready || saving) return;
        setSaving(true);
        try {
            const trimmed = Object.fromEntries(fields.map((field) => [field, value(field)]));
            const result = await getAPI(AgentGitApi).setIdentity(agent.id, connector.id, { identity: await sealAgentIdentity(agent.id, connector.ref, identityOf(host, trimmed)) });
            if (result) onDone(result.identities);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="ai-h" width={640} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="team.detail.identity.title" /></span>
                <h2 id="ai-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                    <Tlt id={`team.detail.identity.dialog.${host}`} data={{ name: agent.name, connector: connector.name }} />
                </h2>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {fields.map((field) => (
                    <div className="f" key={field}>
                        <label className="lbl" htmlFor={`ai-${field}`}><Tlt id={`team.detail.identity.field.${field}`} /></label>
                        {field === "privateKey" ? (
                            <textarea className="in" id={`ai-${field}`} value={values[field] || ""} onChange={(event) => setValues({ ...values, [field]: event.target.value })} placeholder="-----BEGIN RSA PRIVATE KEY-----" spellCheck={false} style={{ ...mono, height: 140, padding: "10px 12px", resize: "vertical" }} />
                        ) : (
                            <input className="in" id={`ai-${field}`} type={field === "clientSecret" ? "password" : "text"} autoComplete="off" value={values[field] || ""} onChange={(event) => setValues({ ...values, [field]: event.target.value })} style={{ ...mono, fontSize: 13 }} />
                        )}
                        {value(field) && !VALID[field]!(value(field)) && <span className="help" style={{ color: "var(--danger)" }}><Tlt id={`team.detail.identity.invalid.${field}`} /></span>}
                    </div>
                ))}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="team.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!ready || saving}><Tlt id="team.save" /></button>
            </div>
        </ProjectsDialog>
    );
}
