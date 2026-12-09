import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";

import {
    type AgentDetail,
    AgentMailboxApi,
    type AgentMailboxInfo,
    ConnectionStatus,
    ConnectorApi,
    type ConnectorInfo,
    ConnectorKind,
    ConnectorStatus,
    RealtimeEventType,
} from "common";

import imap from "../assets/connectors/imap.svg";
import { requestKeySync } from "../helpers/key-sync";
import { openConnectorDetails } from "../helpers/project-content";
import { useRealtime } from "../helpers/realtime";
import { ProjectsDialog } from "./projects-common";
import { ConfirmDialog } from "./projects-dialogs";

//-- The inboxes an agent may read (docs/agent-mail-plan.md §3): the company's IMAP connectors, given to it here by the
//-- tenant owner. Read-only. Giving one lets key sync seal its settings for this agent; its computer then logs in and
//-- reports how it went.

const BADGES: Record<ConnectionStatus, string> = {
    [ConnectionStatus.PENDING]: "pend",
    [ConnectionStatus.CONNECTED]: "okb",
    [ConnectionStatus.FAILED]: "stuck",
    [ConnectionStatus.REVOKED]: "off",
};
//-- the computer's failure categories the console has words for
const ERRORS = ["auth", "tls", "host", "imap_off"];

export function AgentMailboxes({ agent, owner }: { agent: AgentDetail; owner: boolean }) {
    const [mailboxes, setMailboxes] = useState<AgentMailboxInfo[]>();
    const [inboxes, setInboxes] = useState<ConnectorInfo[]>([]);
    //-- each inbox's address, from its sealed settings (the tenant owner's browser opens them)
    const [addresses, setAddresses] = useState<Record<string, string>>({});
    const [adding, setAdding] = useState(false);
    const [removing, setRemoving] = useState<AgentMailboxInfo>();

    const [changes, setChanges] = useState(0);
    const reload = () => setChanges((count) => count + 1);
    useRealtime([RealtimeEventType.AGENT_MAILBOXES], reload, agent.id);
    useEffect(() => {
        let stopped = false;
        void (async () => {
            const result = await getAPI(AgentMailboxApi).listMailboxes(agent.id);
            if (!stopped) setMailboxes(result?.mailboxes || []);
        })();
        return () => {
            stopped = true;
        };
    }, [agent.id, changes]);
    useEffect(() => {
        if (!owner) return;
        void (async () => {
            const all = ((await getAPI(ConnectorApi).list())?.connectors || []).filter(
                (item) => item.kind === ConnectorKind.IMAP && item.status !== ConnectorStatus.REMOVED,
            );
            setInboxes(all);
            const opened = await Promise.all(
                all.map(
                    async (item) =>
                        [item.id, (await openConnectorDetails(item.ref, item.details))?.user || ""] as const,
                ),
            );
            setAddresses(Object.fromEntries(opened.filter(([, user]) => user)));
        })();
    }, [owner, changes]);

    const remove = async () => {
        if (!removing) return;
        const result = await getAPI(AgentMailboxApi).removeMailbox(agent.id, removing.id);
        if (result) setMailboxes(result.mailboxes);
        setRemoving(undefined);
    };

    return (
        <section className="card" aria-labelledby="g-mail">
            <div className="ch">
                <h2 id="g-mail" className="lbl" style={{ margin: 0 }}>
                    <Tlt id="team.detail.comms.mail.title" />{" "}
                    <span className="b idle" style={{ marginLeft: 6 }}>
                        <Tlt id="team.detail.comms.mail.readOnly" />
                    </span>
                </h2>
                {owner && (
                    <button className="btn ghost sm" type="button" onClick={() => setAdding(true)}>
                        <Tlt id="team.detail.comms.mail.add" />
                    </button>
                )}
            </div>
            {mailboxes && !mailboxes.length && (
                <span className="help">
                    <Tlt id="team.detail.comms.mail.empty" data={{ name: agent.name }} />
                </span>
            )}
            {mailboxes?.map((mailbox) => (
                <div className="row" key={mailbox.id} data-testid="mailbox-row">
                    <span className="ico" aria-hidden="true">
                        <img src={imap} width={18} height={18} alt="" />
                    </span>
                    <div style={{ flex: "1 1 240px" }}>
                        <div style={{ fontWeight: 600 }}>{mailbox.name}</div>
                        {addresses[mailbox.connectorId] && addresses[mailbox.connectorId] !== mailbox.name && (
                            <div className="meta">{addresses[mailbox.connectorId]}</div>
                        )}
                    </div>
                    <span className={`b ${mailbox.status ? BADGES[mailbox.status] : "pend"}`}>
                        <span className="d" />
                        <Tlt id={`team.detail.comms.mail.status.${mailbox.status || "NONE"}`} />
                        {mailbox.status === ConnectionStatus.FAILED && (
                            <span>
                                ·{" "}
                                <Tlt
                                    id={`team.detail.comms.mail.error.${ERRORS.includes(mailbox.error || "") ? mailbox.error : "other"}`}
                                />
                            </span>
                        )}
                    </span>
                    {owner && (
                        <button className="btn ghost sm" type="button" onClick={() => setRemoving(mailbox)}>
                            <Tlt id="team.detail.comms.remove" />
                        </button>
                    )}
                </div>
            ))}
            {adding && mailboxes && (
                <AddMailboxDialog
                    agent={agent}
                    inboxes={inboxes.filter((item) => !mailboxes.some((mailbox) => mailbox.connectorId === item.id))}
                    addresses={addresses}
                    onClose={() => setAdding(false)}
                    onDone={(list) => {
                        setMailboxes(list);
                        setAdding(false);
                    }}
                />
            )}
            {removing && (
                <ConfirmDialog
                    label={<Tlt id="team.detail.comms.mail.title" />}
                    title={<Tlt id="team.detail.comms.mail.removeTitle" data={{ inbox: removing.name }} />}
                    body={<Tlt id="team.detail.comms.mail.removeBody" data={{ name: agent.name }} />}
                    confirm={<Tlt id="team.detail.comms.remove" />}
                    onConfirm={remove}
                    onClose={() => setRemoving(undefined)}
                />
            )}
        </section>
    );
}

function AddMailboxDialog({
    agent,
    inboxes,
    addresses,
    onClose,
    onDone,
}: {
    agent: AgentDetail;
    inboxes: ConnectorInfo[];
    addresses: Record<string, string>;
    onClose: () => void;
    onDone: (mailboxes: AgentMailboxInfo[]) => void;
}) {
    const navigator = useNavigator();
    const [picked, setPicked] = useState(inboxes[0]?.id || "");
    const [saving, setSaving] = useState(false);

    const save = async () => {
        if (!picked || saving) return;
        setSaving(true);
        try {
            const result = await getAPI(AgentMailboxApi).addMailbox(agent.id, { connectorId: picked });
            //-- the inbox's settings are sealed for this agent now, in this browser
            requestKeySync();
            if (result) onDone(result.mailboxes);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="mb-h" width={520} onClose={onClose}>
            <h2 id="mb-h" className="mono" style={{ margin: 0, fontSize: 20, fontWeight: 500 }}>
                <Tlt id="team.detail.comms.mail.addTitle" data={{ name: agent.name }} />
            </h2>
            {inboxes.length ? (
                <div className="f">
                    <label className="lbl" htmlFor="mb-inbox">
                        <Tlt id="team.detail.comms.mail.inbox" />
                    </label>
                    <select
                        className="fin"
                        id="mb-inbox"
                        value={picked}
                        onChange={(event) => setPicked(event.target.value)}
                    >
                        {inboxes.map((item) => (
                            <option key={item.id} value={item.id}>
                                {addresses[item.id] && addresses[item.id] !== item.name
                                    ? `${item.name} (${addresses[item.id]})`
                                    : item.name}
                            </option>
                        ))}
                    </select>
                    <span className="help">
                        <Tlt id="team.detail.comms.mail.addHelp" data={{ name: agent.name }} />
                    </span>
                </div>
            ) : (
                <span className="help">
                    <Tlt id="team.detail.comms.mail.none" />
                </span>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}>
                    <Tlt id="connectors.cancel" />
                </button>
                {inboxes.length ? (
                    <button className="btn primary" type="button" onClick={save} disabled={!picked || saving}>
                        <Tlt id="team.detail.comms.mail.give" />
                    </button>
                ) : (
                    <a
                        className="btn primary"
                        href="/connectors"
                        onClick={(event) => {
                            event.preventDefault();
                            navigator.navigate("/connectors");
                        }}
                    >
                        <Tlt id="team.detail.comms.mail.toConnectors" />
                    </a>
                )}
            </div>
        </ProjectsDialog>
    );
}
