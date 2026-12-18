import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Fields, Icon } from "ui";

import {
    CONNECTOR_CHOICES,
    CONNECTOR_ROLES,
    type CatalogEntry,
    AgentMailboxApi,
    ConnectorAccess,
    ConnectorApi,
    type ConnectorInfo,
    ConnectorKind,
    ConnectorStatus,
    checkConnectorDetails,
    MailProvider,
    MailSecurity,
    mailDomainOf,
    RealtimeEventType,
    Role,
    SignInState,
    type TeamAgent,
} from "common";

import { AccessTable, ConnectorFields, ImapAddress, ImapFields, SignInSetup } from "../components/connector-form";
import { ConnectorIcon } from "../components/connector-icon";
import { useIsOwner } from "../components/console-shell";
import { Loading } from "../components/loading";
import { ProjectsDialog } from "../components/projects-common";
import { findSecretary, newRef } from "../helpers/connector-sign-in";
import { notify } from "../helpers/notify";
import { useRealtime } from "../helpers/realtime";
import { sealConnector } from "../helpers/project-content";

import "./connectors.css";

//-- Connectors (docs/connector-sign-in-plan.md): the catalog's sources the company approved its agents to use. Adding
//-- one is the owner's approval; the owner then signs in once on its page, and the secretary keeps the token. Details
//-- are sealed here, in the browser.

//-- the catalog's prefilled values
const defaultsOf = (entry: CatalogEntry) => Object.fromEntries(entry.fields.flatMap((field) => (field.default ? [[field.key, field.default]] : [])));

const STEPS = ["kind", "who", "details"] as const;
//-- an inbox: its email address (settings guessed from its domain), then its settings; no access step (docs/agent-mail-plan.md §2)
const MAIL_STEPS = ["kind", "email", "server"] as const;
//-- the tenant owner's chat: a name, then signing in on its page; no access step (design/google-chat-read-plan.md)
const CHAT_STEPS = ["kind", "details"] as const;

function AddConnectorDialog({ secretary, onClose, onDone }: { secretary: TeamAgent | null; onClose: () => void; onDone: (connector: ConnectorInfo) => void }) {
    const navigator = useNavigator();
    const [step, setStep] = useState(0);
    const [catalogId, setCatalogId] = useState(CONNECTOR_CHOICES[0].id);
    const entry = CONNECTOR_CHOICES.find((item) => item.id === catalogId) || CONNECTOR_CHOICES[0];
    const [name, setName] = useState("");
    const [fields, setFields] = useState<Record<string, string>>(() => defaultsOf(entry));
    const [access, setAccess] = useState(entry.access);
    const [saving, setSaving] = useState(false);
    //-- an inbox: the address typed, and the provider its settings were guessed for
    const [email, setEmail] = useState("");
    const address = email.trim().toLowerCase();
    const mailDomain = /^[^\s@]+@[^\s@]+$/.test(address) ? mailDomainOf(address) : "";
    const [provider, setProvider] = useState<MailProvider>();
    const [looking, setLooking] = useState(false);
    const steps = entry.mail ? MAIL_STEPS : entry.chat ? CHAT_STEPS : STEPS;
    //-- signing in needs the secretary (it keeps the token); an inbox doesn't
    const needsSecretary = !!entry.signIn && !secretary;

    const pick = (id: string) => {
        const next = CONNECTOR_CHOICES.find((item) => item.id === id);
        if (!next) return;
        setCatalogId(id);
        setAccess(next.access);
        setFields(defaultsOf(next));
        setProvider(undefined);
    };

    //-- the settings guessed for the address's domain prefill the next step; a lookup that fails still goes on, with a guess
    const lookUp = async () => {
        if (!mailDomain || looking) return;
        setLooking(true);
        try {
            //-- the platform looks every domain up, a well-known provider's too (the domain only: never the address or a
            //-- password)
            const found = await getAPI(AgentMailboxApi)
                .discover(mailDomain)
                .catch(() => undefined);
            setFields({
                ...fields,
                host: found?.host || `imap.${mailDomain}`,
                port: String(found?.port || 993),
                security: found?.security || MailSecurity.TLS,
                user: address,
            });
            setProvider(found?.provider);
            setStep(step + 1);
        } finally {
            setLooking(false);
        }
    };

    const checked = checkConnectorDetails(entry, fields);
    const stepReady = entry.mail
        ? [true, !!mailDomain && !looking, "details" in checked]
        : entry.chat
          ? [!needsSecretary, !!name.trim() && "details" in checked]
          : [!needsSecretary, CONNECTOR_ROLES.some((role) => access[role] !== ConnectorAccess.NONE), !!name.trim() && "details" in checked];
    const last = step === steps.length - 1;

    const save = async () => {
        if (!stepReady.every(Boolean) || saving || !("details" in checked)) return;
        setSaving(true);
        try {
            const ref = newRef();
            const created = await getAPI(ConnectorApi).create({
                ref,
                //-- a mailbox's name is optional: its address when left empty
                name: name.trim() || (entry.mail ? (fields.user || "").trim() : ""),
                catalogId,
                auth: entry.auth,
                secretaryAccess: access[Role.SECRETARY],
                pmAccess: access[Role.PROJECT_MANAGER],
                engineerAccess: access[Role.ENGINEER],
                details: await sealConnector(ref, checked.details),
            });
            if (!created) return;
            onDone(created);
        } finally {
            setSaving(false);
        }
    };

    const next = () => (entry.mail && steps[step] === "email" ? void lookUp() : setStep(step + 1));
    const busy = looking || saving;

    return (
        <ProjectsDialog labelledBy="cn-h" width={640} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="connectors.add.stepOf" data={{ step: String(step + 1), total: String(steps.length) }} /></span>
                <h2 id="cn-h" className="mono" style={{ margin: 0, fontSize: 20, fontWeight: 500 }}><Tlt id={`connectors.add.step.${steps[step]}`} /></h2>
            </div>
            <Fields busy={busy}>
            {step === 0 && (
                <>
                    <div className="kinds" role="radiogroup" aria-label={getText(<Tlt id="connectors.add.kind" />)}>
                        {CONNECTOR_CHOICES.map((item) => (
                            <button key={item.id} className={`kind ${item.id === catalogId ? "on" : ""}`} type="button" role="radio" aria-checked={item.id === catalogId} onClick={() => pick(item.id)}>
                                <ConnectorIcon kind={item.kind} size={28} />
                                <Tlt id={`connectors.catalog.${item.id}`} />
                            </button>
                        ))}
                    </div>
                    {needsSecretary && (
                        <span className="help" role="alert">
                            <Tlt id="connectors.noSecretary.body" />{" "}
                            <a href="/team/hire-secretary" onClick={(event) => { event.preventDefault(); navigator.navigate("/team/hire-secretary"); }}><Tlt id="connectors.noSecretary.hire" /></a>
                        </span>
                    )}
                </>
            )}
            {steps[step] === "who" && <AccessTable entry={entry} access={access} onChange={setAccess} />}
            {steps[step] === "details" && (
                <>
                    <div className="f">
                        <label className="lbl" htmlFor="cn-name"><Tlt id="connectors.add.name" /></label>
                        <input className="fin" id="cn-name" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.name`} />)} />
                    </div>
                    <ConnectorFields entry={entry} fields={fields} checked={checked} onChange={setFields} />
                    <SignInSetup entry={entry} />
                    <span className="meta"><Tlt id="connectors.add.help" /></span>
                </>
            )}
            {entry.mail && step === 1 && (
                <div className="f">
                    <label className="lbl" htmlFor="cn-email"><Tlt id="connectors.field.email" /></label>
                    <input
                        className="fin"
                        id="cn-email"
                        type="email"
                        value={email}
                        maxLength={320}
                        autoFocus
                        onChange={(event) => setEmail(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter" && stepReady[1]) void lookUp();
                        }}
                        placeholder={getText(<Tlt id="connectors.placeholder.imap.email" />)}
                        aria-describedby="cn-email-hint"
                        autoComplete="off"
                        style={{ fontFamily: '"JetBrains Mono", monospace' }}
                    />
                    {looking && <span className="help" id="cn-email-hint"><Tlt id="connectors.imap.looking" /></span>}
                </div>
            )}
            {entry.mail && step === 2 && (
                <>
                    <ImapAddress address={fields.user || ""} />
                    <ImapFields fields={fields} checked={checked} provider={provider} addressFixed onChange={setFields} />
                    <div className="f">
                        <label className="lbl" htmlFor="cn-name"><Tlt id="connectors.add.nameOptional" /></label>
                        <input className="fin" id="cn-name" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} placeholder={fields.user || ""} />
                    </div>
                </>
            )}
            </Fields>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="connectors.cancel" /></button>
                {step > 0 && <button className="btn secondary" type="button" onClick={() => setStep(step - 1)} disabled={busy}><Tlt id="connectors.add.back" /></button>}
                {last ? (
                    <button className="btn primary" type="button" onClick={save} disabled={!stepReady[step] || busy} aria-busy={saving}><Tlt id="connectors.add.submit" /></button>
                ) : (
                    <button className="btn primary" type="button" onClick={next} disabled={!stepReady[step] || busy} aria-busy={looking}><Tlt id="connectors.add.next" /></button>
                )}
            </div>
        </ProjectsDialog>
    );
}

//-- the sign-in state's badge: signed in, waiting on the secretary, not signed in yet, or lost (the tenant owner signs in again)
const signInClass = (state: SignInState) =>
    state === SignInState.SIGNED_IN ? "okb" : state === SignInState.WAITING ? "idle" : state === SignInState.NEEDS_SIGN_IN ? "off" : "act";

export default function ConnectorsPage() {
    const navigator = useNavigator();
    const owner = useIsOwner();
    const [connectors, setConnectors] = useState<ConnectorInfo[]>();
    const [adding, setAdding] = useState(false);
    //-- undefined while unknown, null when there's no active secretary, false when the lookup failed
    const [secretary, setSecretary] = useState<TeamAgent | null | false>();

    const reload = async () => setConnectors((await getAPI(ConnectorApi).list())?.connectors || []);
    useEffect(() => {
        void (async () => setConnectors((await getAPI(ConnectorApi).list())?.connectors || []))();
        void (async () => setSecretary(await findSecretary().then((found) => found || null, () => false as const)))();
    }, []);
    //-- a sign-in lost or made again shows without reloading the page
    useRealtime([RealtimeEventType.CONNECTORS], () => void reload());

    return (
        <div className="pg-connectors af-page" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500 }}><Tlt id="connectors.title" /></h1>
                    <p className="help" style={{ margin: 0 }}><Tlt id="connectors.intro" /></p>
                </div>
                {owner && secretary !== undefined && secretary !== false && <button className="btn primary" type="button" onClick={() => setAdding(true)}><Tlt id="connectors.addButton" /></button>}
            </div>
            {owner && (secretary === undefined || secretary === false) ? (
                //-- Add connector opens the add form or "hire a secretary first": until the lookup answers, the page says so
                <div className="af-loading" style={{ flexDirection: "column", gap: 16, textAlign: "center" }}>
                    <Icon name={secretary === false ? "warning" : "user"} size={64} strokeWidth={1.25} color={secretary === false ? "var(--danger)" : "var(--ink-faint)"} />
                    <p className="help" role={secretary === false ? "alert" : "status"} style={{ margin: 0 }}>
                        <Tlt id={secretary === false ? "connectors.add.checkFailed" : "connectors.add.checking"} />
                    </p>
                </div>
            ) : !connectors ? (
                <Loading page />
            ) : !connectors.length ? (
                <section className="panel" style={{ alignItems: "center", gap: 16, padding: "40px 16px", textAlign: "center" }}>
                    <Icon name="connectors" size={64} strokeWidth={1.25} color="var(--ink-faint)" />
                    <p className="help" style={{ margin: 0 }}><Tlt id="connectors.empty" /></p>
                </section>
            ) : (
                <section className="panel" style={{ padding: 0, gap: 0, overflowX: "auto" }}>
                    <table>
                        <thead>
                            <tr>
                                <th><Tlt id="connectors.col.name" /></th>
                                <th><Tlt id="connectors.col.kind" /></th>
                                <th><Tlt id="connectors.col.projects" /></th>
                                <th><Tlt id="connectors.col.signIn" /></th>
                                <th><Tlt id="connectors.col.status" /></th>
                            </tr>
                        </thead>
                        <tbody>
                            {connectors.map((connector) => (
                                <tr key={connector.id} data-testid="connector-row" style={{ cursor: "pointer" }} onClick={() => navigator.navigate(`/connectors/${connector.id}`)}>
                                    <td>
                                        <span className="name-cell">
                                            <a href={`/connectors/${connector.id}`} onClick={(event) => event.preventDefault()} style={{ fontWeight: 600 }}>{connector.name}</a>
                                            {/* beside the name too: the state column is off screen on a narrow window */}
                                            {connector.signInState === SignInState.NEEDS_SIGN_IN && (
                                                <span className="b off" data-testid="needs-sign-in"><span className="d" /><Tlt id="connectors.signIn.state.NEEDS_SIGN_IN" /></span>
                                            )}
                                        </span>
                                    </td>
                                    <td className="meta"><Tlt id={`connectors.kind.${connector.kind}`} /></td>
                                    {connector.kind === ConnectorKind.IMAP || connector.kind === ConnectorKind.GOOGLE_CHAT_READ ? (
                                        <td className="meta"><Tlt id="connectors.imap.agents" data={{ count: String(connector.allowed) }} /></td>
                                    ) : (
                                        <td className="meta">{connector.projectIds.length === 0 ? <Tlt id="connectors.detail.noProjects" /> : connector.projectIds.length === 1 ? <Tlt id="connectors.project" /> : <Tlt id="connectors.projects" data={{ count: String(connector.projectIds.length) }} />}</td>
                                    )}
                                    {/* an inbox signs in with a password: no sign-in to keep; Google Chat's is kept like any other */}
                                    {connector.kind === ConnectorKind.IMAP ? (
                                        <td className="meta">—</td>
                                    ) : (
                                        <td><span className={`b ${signInClass(connector.signInState)}`}><span className="d" /><Tlt id={`connectors.signIn.state.${connector.signInState}`} /></span></td>
                                    )}
                                    <td><span className={`b ${connector.status === ConnectorStatus.ACTIVE ? "okb" : "off"}`}><span className="d" /><Tlt id={`connectors.status.${connector.status}`} /></span></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}
            {adding && secretary !== undefined && secretary !== false && (
                <AddConnectorDialog
                    secretary={secretary}
                    onClose={() => setAdding(false)}
                    onDone={(created) => {
                        setAdding(false);
                        notify({ message: getText(<Tlt id="connectors.added" data={{ name: created.name }} />), kind: "ok" });
                        navigator.navigate(`/connectors/${created.id}`);
                    }}
                />
            )}
        </div>
    );
}

