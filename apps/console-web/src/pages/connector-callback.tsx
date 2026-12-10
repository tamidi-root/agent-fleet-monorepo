import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useRef, useState } from "react";

import { ConnectorApi, ConnectorRequestKind, ConnectorRequestStatus, type ExchangeCodeInput } from "common";

import { Loading } from "../components/loading";
import { askSecretary, CALLBACK_PATH, EXCHANGE_WAIT_MS, findSecretary, keepSignInError, SecretaryUnreachable, takePendingSignIn, waitForRequest } from "../helpers/connector-sign-in";
import { notify } from "../helpers/notify";

import "./connectors.css";

//-- Back from the provider's sign-in page (docs/connector-sign-in-plan.md §2): the code and the PKCE verifier are sealed
//-- here for the tenant key and the secretary, whose computer exchanges them for the tokens. This page waits for it.
export default function ConnectorCallbackPage() {
    const navigator = useNavigator();
    const started = useRef(false);
    //-- false once the page is left: the wait stops
    const alive = useRef(true);
    const [error, setError] = useState<string>();
    const [connectorId, setConnectorId] = useState<string>();

    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);

    useEffect(() => {
        if (started.current) return;
        started.current = true;
        const query = new URLSearchParams(window.location.search);
        //-- the code isn't left in the address bar or the history
        window.history.replaceState(null, "", CALLBACK_PATH);
        const pending = takePendingSignIn();

        const finish = (id: string, message?: string) => {
            if (message) keepSignInError(id, message);
            else notify({ message: getText(<Tlt id="connectors.callback.done" />), kind: "ok" });
            navigator.navigate(`/connectors/${id}`);
        };

        void (async () => {
            if (!pending) return setError(getText(<Tlt id="connectors.callback.expired" />));
            setConnectorId(pending.connectorId);
            const refused = query.get("error");
            //-- Google: the tenant owner's organization doesn't allow our app
            if (refused === "admin_policy_enforced") return finish(pending.connectorId, getText(<Tlt id="connectors.signIn.adminBlocked" />));
            if (refused) return finish(pending.connectorId, query.get("error_description") || refused);
            const code = query.get("code");
            if (!code || query.get("state") !== pending.state) return finish(pending.connectorId, getText(<Tlt id="connectors.callback.expired" />));

            try {
                const [list, secretary] = await Promise.all([getAPI(ConnectorApi).list(), findSecretary()]);
                const connector = list?.connectors.find((item) => item.id === pending.connectorId);
                if (!connector) return setError(getText(<Tlt id="connectors.notFound" />));
                if (!secretary) return finish(connector.id, getText(<Tlt id="connectors.signIn.noSecretary" />));
                const input: ExchangeCodeInput = { code, verifier: pending.verifier, redirectUri: pending.redirectUri };
                const created = await askSecretary(connector, secretary.id, ConnectorRequestKind.EXCHANGE, { input });
                if (!created) return finish(connector.id, getText(<Tlt id="connectors.signIn.failed" />));
                const request = await waitForRequest(connector.id, created, EXCHANGE_WAIT_MS, () => !alive.current);
                if (!alive.current) return;
                if (request.status === ConnectorRequestStatus.DONE) return finish(connector.id);
                finish(connector.id, request.status === ConnectorRequestStatus.FAILED ? request.error || getText(<Tlt id="connectors.signIn.failed" />) : getText(<Tlt id="connectors.callback.timeout" />));
            } catch (caught) {
                finish(pending.connectorId, getText(<Tlt id={caught instanceof SecretaryUnreachable ? "connectors.signIn.noKey" : "connectors.signIn.failed"} />));
            }
        })();
    }, [navigator]);

    return (
        <div className="pg-connectors af-page" style={{ minHeight: "60vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div role={error ? "alert" : "status"} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, maxWidth: 440, textAlign: "center" }}>
                {!error && <Loading bare />}
                <h1 className="mono" style={{ margin: 0, fontSize: 22, lineHeight: "28px", fontWeight: 500 }}>
                    <Tlt id="connectors.callback.title" />
                </h1>
                <p className="help" style={{ margin: 0, ...(error && { color: "var(--danger)" }) }}>
                    {error || <Tlt id="connectors.callback.waiting" />}
                </p>
                {error && (
                    <a className="btn secondary" href={connectorId ? `/connectors/${connectorId}` : "/connectors"} onClick={(event) => { event.preventDefault(); navigator.navigate(connectorId ? `/connectors/${connectorId}` : "/connectors"); }}>
                        <Tlt id="connectors.callback.back" />
                    </a>
                )}
            </div>
        </div>
    );
}
