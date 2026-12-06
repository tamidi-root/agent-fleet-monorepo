import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";

import {
    AgentGitApi,
    type AgentGitKeyInfo,
    type AgentDetail,
    ConnectorKind,
    generateSshKeyPair,
    ProjectApi,
    randomBytes,
    toBase64Url,
    type UpdateAgentGitKeyBody,
} from "common";

import { notify } from "../helpers/notify";
import { sealAgentGitKey } from "../helpers/project-content";
import { ConnectorIcon } from "./connector-icon";
import { ConfirmDialog } from "./projects-dialogs";

//-- An agent's git access to the company's code hosts (docs/agent-git-access-plan.md §1, docs/connector-sign-in-plan.md
//-- §6): one SSH key per engineer or PM, made in the tenant owner's browser, its private half sealed here for the company
//-- key (key sync adds the agent's), its public half added by the tenant owner to their own GitHub / Azure DevOps
//-- account. A PM's API access is the connector's shared sign-in, set up on the connector's page.

type Host = ConnectorKind.GITHUB | ConnectorKind.AZURE_DEVOPS;
const HOSTS: Host[] = [ConnectorKind.GITHUB, ConnectorKind.AZURE_DEVOPS];
const ADDED: Record<Host, "addedGithub" | "addedAzure"> = { [ConnectorKind.GITHUB]: "addedGithub", [ConnectorKind.AZURE_DEVOPS]: "addedAzure" };
const isHost = (kind?: ConnectorKind): kind is Host => kind === ConnectorKind.GITHUB || kind === ConnectorKind.AZURE_DEVOPS;

const newRef = () => toBase64Url(randomBytes(16)).slice(0, 22);
const mono = { fontFamily: '"JetBrains Mono", monospace', fontSize: 12 } as const;

//-- the code hosts an agent's projects use (as PM or engineer)
const useProjectHosts = (agentId: string) => {
    const [kinds, setKinds] = useState<Host[]>();
    useEffect(() => {
        void (async () => {
            const projects = ((await getAPI(ProjectApi).listProjects())?.projects || []).filter((project) => project.pm?.id === agentId || project.engineers.some((engineer) => engineer.id === agentId));
            const codes = projects.flatMap((project) => (project.code && isHost(project.code.kind) ? [project.code] : []));
            setKinds(HOSTS.filter((host) => codes.some((code) => code.kind === host)));
        })();
    }, [agentId]);
    return kinds;
};

export function AgentGitKey({ agent, owner }: { agent: AgentDetail; owner: boolean }) {
    const [key, setKey] = useState<AgentGitKeyInfo | null>();
    const [busy, setBusy] = useState(false);
    const [confirming, setConfirming] = useState<"replace" | "remove">();
    const kinds = useProjectHosts(agent.id);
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
