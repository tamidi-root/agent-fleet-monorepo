import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";

import {
    AgentGitApi,
    type AgentGitKeyInfo,
    type AgentDetail,
    generateSshKeyPair,
    randomBytes,
    toBase64Url,
    type UpdateAgentGitKeyBody,
} from "common";

import { notify } from "../helpers/notify";
import { sealAgentGitKey } from "../helpers/project-content";
import { ConfirmDialog } from "./projects-dialogs";

//-- An agent's git access to the company's code hosts (docs/agent-git-access-plan.md §1, docs/connector-sign-in-plan.md
//-- §6): one SSH key per engineer or PM, made in the tenant owner's browser, its private half sealed here for the company
//-- key (key sync adds the agent's), its public half added by the tenant owner to their own GitHub / Azure DevOps
//-- account. A PM's API access is the connector's shared sign-in, set up on the connector's page.

const newRef = () => toBase64Url(randomBytes(16)).slice(0, 22);
const mono = { fontFamily: '"JetBrains Mono", monospace', fontSize: 12 } as const;

export function AgentGitKey({ agent, owner }: { agent: AgentDetail; owner: boolean }) {
    const [key, setKey] = useState<AgentGitKeyInfo | null>();
    const [busy, setBusy] = useState(false);
    const [marking, setMarking] = useState(false);
    const [confirming, setConfirming] = useState<"replace" | "remove">();

    useEffect(() => {
        void (async () => setKey((await getAPI(AgentGitApi).getGitKey(agent.id))?.key ?? null))();
    }, [agent.id]);

    const make = async () => {
        if (busy) return;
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
        if (marking) return;
        setMarking(true);
        try {
            const saved = await getAPI(AgentGitApi).updateGitKey(agent.id, body);
            if (saved) setKey(saved);
        } finally {
            setMarking(false);
        }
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
                                <button className="btn danger sm" type="button" onClick={() => setConfirming("remove")} disabled={busy}><Tlt id="team.detail.comms.remove" /></button>
                            </>
                        ) : (
                            <button className="btn secondary sm" type="button" onClick={make} disabled={busy} aria-busy={busy}><Tlt id={busy ? "team.detail.git.making" : "team.detail.git.make"} /></button>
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
                    {key.previousPublicKey && (
                        <div className="row">
                            <span className="help" style={{ flex: "1 1 240px", color: "var(--danger)" }}>
                                <Tlt id="team.detail.git.removeOld" /> <span style={mono}>…{key.previousPublicKey.split(" ")[1]?.slice(-16)}</span>
                            </span>
                            {owner && <button className="btn ghost sm" type="button" onClick={() => update({ previousRemoved: true })} disabled={marking} aria-busy={marking}><Tlt id="team.detail.git.done" /></button>}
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
