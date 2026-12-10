import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useRef, useState } from "react";
import { Fields, Icon } from "ui";

import {
    type CatalogEntry,
    checkFields,
    type ConnectorClient,
    ConnectorApi,
    type ConnectorInfo,
    ConnectorRequestKind,
    ConnectorRequestStatus,
    type ExchangeCodeInput,
    fillTemplate,
    LOOPBACK_CALLBACK,
    type TeamAgent,
    type TokenInput,
    tokenServerOf,
} from "common";

import { askSecretary, codeFromLoopback, EXCHANGE_WAIT_MS, type PendingSignIn, QUICK_WAIT_MS, SecretaryUnreachable, signInLink, waitForRequest } from "../helpers/connector-sign-in";
import { ProjectsDialog } from "./projects-common";

type Way = "token" | "loopback";

//-- Signing in where the provider won't send the browser back to the console (docs/connector-sign-in-plan.md §14): a
//-- personal access token, or a sign-in whose tab lands on localhost and whose address the tenant owner pastes back.
//-- `clientFor` gives the sign-in client registered for a callback (registering it when needed), or why there's none.
export function ConnectorSignInDialog({
    connector,
    entry,
    details,
    secretary,
    clientFor,
    onClose,
    onDone,
}: {
    connector: ConnectorInfo;
    entry: CatalogEntry;
    details: Record<string, string>;
    secretary: TeamAgent;
    clientFor: (redirect: string) => Promise<ConnectorClient | string>;
    onClose: () => void;
    onDone: (connector: ConnectorInfo) => void;
}) {
    const spec = entry.signIn!;
    const ways: Way[] = [...(spec.token ? (["token"] as const) : []), ...(spec.loopback ? (["loopback"] as const) : [])];
    const [way, setWay] = useState<Way | undefined>(ways.length === 1 ? ways[0] : undefined);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    //-- false once the dialog is closed: a wait stops
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);

    //-- the token form
    const serverUrl = entry.serverUrl ? fillTemplate(entry.serverUrl, details) : "";
    const [token, setToken] = useState("");
    const [values, setValues] = useState<Record<string, string>>({});
    const server = spec.token ? tokenServerOf(spec.token, serverUrl) : "";
    const checked = spec.token ? checkFields(spec.token.fields, values) : { details: {} };
    const tokenReady = !!token.trim() && /^https:\/\/[^\s{}]+$/.test(server.trim()) && "details" in checked;

    //-- the loopback sign-in: what its return needs, and the address pasted back
    const [pending, setPending] = useState<PendingSignIn>();
    const [blockedLink, setBlockedLink] = useState("");
    const [address, setAddress] = useState("");

    //-- a request to the secretary, then the connector read again once it's done
    const run = async (kind: ConnectorRequestKind, input: unknown, waitMs: number) => {
        const created = await askSecretary(connector, secretary.id, kind, { input });
        if (!created) return setError(getText(<Tlt id="connectors.signIn.failed" />));
        const request = await waitForRequest(connector.id, created, waitMs, () => !alive.current);
        if (!alive.current) return;
        if (request.status === ConnectorRequestStatus.FAILED) return setError(request.error || getText(<Tlt id="connectors.signIn.failed" />));
        if (request.status !== ConnectorRequestStatus.DONE) return setError(getText(<Tlt id="connectors.signIn.offline" />));
        const found = (await getAPI(ConnectorApi).list())?.connectors.find((item) => item.id === connector.id);
        if (found) onDone(found);
    };

    const guarded = async (work: () => Promise<void>) => {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await work();
        } catch (caught) {
            setError(getText(<Tlt id={caught instanceof SecretaryUnreachable ? "connectors.signIn.noKey" : "connectors.signIn.failed"} />));
        } finally {
            if (alive.current) setBusy(false);
        }
    };

    const saveToken = () =>
        guarded(async () => {
            if (!tokenReady || !("details" in checked)) return;
            const input: TokenInput = { token: token.trim(), server: server.trim(), values: checked.details };
            await run(ConnectorRequestKind.TOKEN, input, QUICK_WAIT_MS);
        });

    const openSignIn = () => {
        //-- the tab is opened on the click itself (a popup blocker allows that), then sent to the sign-in page
        const tab = window.open("about:blank", "_blank");
        return guarded(async () => {
            const client = await clientFor(LOOPBACK_CALLBACK);
            if (typeof client === "string") {
                tab?.close();
                return setError(client || getText(<Tlt id="connectors.signIn.failed" />));
            }
            const link = await signInLink({ entry, connector, details, client, redirect: LOOPBACK_CALLBACK });
            if (!link) {
                tab?.close();
                return setError(getText(<Tlt id="connectors.signIn.failed" />));
            }
            setPending(link.pending);
            setAddress("");
            if (tab) {
                tab.opener = null;
                tab.location.href = link.url;
            } else setBlockedLink(link.url);
        });
    };

    const finishSignIn = () =>
        guarded(async () => {
            if (!pending) return;
            const found = codeFromLoopback(address, pending);
            if (!found) return setError(getText(<Tlt id="connectors.loopback.invalid" />));
            if ("error" in found) return setError(found.error);
            const input: ExchangeCodeInput = { code: found.code, verifier: pending.verifier, redirectUri: pending.redirectUri };
            await run(ConnectorRequestKind.EXCHANGE, input, EXCHANGE_WAIT_MS);
        });

    const host = serverUrl ? new URL(serverUrl).host : "";

    return (
        <ProjectsDialog labelledBy="cs-h" width={560} onClose={onClose}>
            <h2 id="cs-h" className="mono" style={{ margin: 0, fontSize: 20, fontWeight: 500 }}>
                <Tlt id="connectors.signInWay.title" data={{ name: connector.name }} />
            </h2>
            <Fields busy={busy}>
                {!way && (
                    <div className="ways">
                        {ways.map((item) => (
                            <button key={item} className="way" type="button" onClick={() => setWay(item)}>
                                <span className="way-ic">
                                    <Icon name={item === "token" ? "lock" : "link"} size={18} />
                                </span>
                                <span className="way-txt">
                                    <span className="way-name">
                                        <Tlt id={`connectors.signInWay.${item}`} />
                                    </span>
                                    <span className="way-help">
                                        <Tlt id={`connectors.signInWay.${item}.help`}/>
                                    </span>
                                </span>
                                <Icon name="arrow" size={16} />
                            </button>
                        ))}
                    </div>
                )}

                {way === "token" && spec.token && (
                    <>
                        <span className="help">
                            <Tlt id={`connectors.token.intro.${entry.id}`} />
                        </span>
                        <div className="f">
                            <label className="lbl" htmlFor="cs-server">
                                <Tlt id="connectors.token.server" />
                            </label>
                            <input className="fin" id="cs-server" value={server} readOnly aria-describedby="cs-server-hint" style={{ fontFamily: '"JetBrains Mono", monospace' }} />
                            <span className="help" id="cs-server-hint">
                                <Tlt id="connectors.token.serverHint" />
                            </span>
                        </div>
                        <div className="f">
                            <label className="lbl" htmlFor="cs-token">
                                <Tlt id="connectors.token.token" />
                            </label>
                            <input className="fin" id="cs-token" type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="new-password" style={{ fontFamily: '"JetBrains Mono", monospace' }} />
                        </div>
                        {spec.token.fields.map((field) => (
                            <div className="f" key={field.key}>
                                <label className="lbl" htmlFor={`cs-${field.key}`}>
                                    <Tlt id={`connectors.field.${field.key}`} />
                                </label>
                                <input
                                    className="fin"
                                    id={`cs-${field.key}`}
                                    value={values[field.key] || ""}
                                    onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
                                    placeholder={getText(<Tlt id={`connectors.placeholder.${entry.id}.${field.key}`} />)}
                                    aria-describedby={`cs-${field.key}-hint`}
                                    disabled={!token.trim()}
                                    autoComplete="off"
                                    style={{ fontFamily: '"JetBrains Mono", monospace' }}
                                />
                                {"field" in checked && checked.field === field.key && values[field.key]?.trim() ? (
                                    <span className="help" id={`cs-${field.key}-hint`} role="alert" style={{ color: "var(--danger)" }}>
                                        <Tlt id={`connectors.invalid.${entry.id}.${field.key}`} />
                                    </span>
                                ) : (
                                    <span className="help" id={`cs-${field.key}-hint`}>
                                        <Tlt id={`connectors.hint.${entry.id}.${field.key}`} />
                                    </span>
                                )}
                            </div>
                        ))}
                    </>
                )}

                {way === "loopback" && (
                    <ol className="steps">
                        <li>
                            <Tlt id="connectors.loopback.step1" data={{ host }} />
                            <button className="btn secondary sm" type="button" onClick={openSignIn} aria-busy={busy && !pending}>
                                <Tlt id={pending ? "connectors.loopback.again" : "connectors.loopback.open"} />
                            </button>
                            {blockedLink && (
                                <a href={blockedLink} target="_blank" rel="noreferrer">
                                    <Tlt id="connectors.loopback.blocked" />
                                </a>
                            )}
                        </li>
                        <li>
                            <label htmlFor="cs-address">
                                <Tlt id="connectors.loopback.step2" />
                            </label>
                            <input className="fin" id="cs-address" value={address} onChange={(event) => setAddress(event.target.value)} disabled={!pending} placeholder={`${LOOPBACK_CALLBACK}?code=…`} autoComplete="off" style={{ fontFamily: '"JetBrains Mono", monospace' }} />
                        </li>
                    </ol>
                )}
            </Fields>

            {error && (
                <span className="help" role="alert" style={{ color: "var(--danger)" }}>
                    {error}
                </span>
            )}

            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                {way && ways.length > 1 ? (
                    <button className="btn ghost" type="button" disabled={busy} onClick={() => { setWay(undefined); setError(""); }}>
                        <Tlt id="connectors.add.back" />
                    </button>
                ) : (
                    <span />
                )}
                <div style={{ display: "flex", gap: 8 }}>
                    <button className="btn ghost" type="button" onClick={onClose}>
                        <Tlt id="connectors.cancel" />
                    </button>
                    {way === "token" && (
                        <button className="btn primary" type="button" onClick={saveToken} disabled={!tokenReady || busy} aria-busy={busy}>
                            <Tlt id="connectors.token.save" />
                        </button>
                    )}
                    {way === "loopback" && (
                        <button className="btn primary" type="button" onClick={finishSignIn} disabled={!pending || !address.trim() || busy} aria-busy={busy && !!pending}>
                            <Tlt id="connectors.loopback.finish" />
                        </button>
                    )}
                </div>
            </div>
        </ProjectsDialog>
    );
}
