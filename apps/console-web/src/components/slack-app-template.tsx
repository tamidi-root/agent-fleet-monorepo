import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useState } from "react";
import { ConnectorApi, type ConnectorInfo, type ConnectorListenerSecret, SLACK_APP_TOKEN } from "common";
import { Icon } from "ui";

import { notify } from "../helpers/notify";
import { sealConnector } from "../helpers/project-content";
import { ProjectsDialog } from "./projects-common";

//-- A Slack app for the company's workspace (design/connectors-plan.md §6.3), with no bot: every agent is a member with its
//-- own account, and the app's user events are the messages those accounts see (a direct message, a mention, a thread).
//-- Socket Mode: the agents listen over an outbound connection opened with the app-level token, so there is no public
//-- endpoint. Pasted into Slack's "Create from a manifest" (api.slack.com/apps). Keep it an internal app: Slack's MCP
//-- server refuses unlisted ones. Slack's MCP server must also be turned on for the app (Agents → Slack Model Context
//-- Protocol (MCP) Server): there is no manifest field for it, so it's a step of its own.
const slackAppManifest = (name: string) => `display_information:
  name: ${JSON.stringify(name.slice(0, 35))}
  description: The company's AI agents on Slack, in real time
oauth_config:
  scopes:
    #-- what Slack's MCP server (mcp.slack.com) needs, on each agent's own user token, and the messages it listens to
    user:
      - canvases:read
      - canvases:write
      - channels:history
      - channels:read
      - channels:write
      - chat:write
      - emoji:read
      - files:read
      - files:write
      - groups:history
      - groups:read
      - groups:write
      - im:history
      - im:read
      - im:write
      - lists:read
      - lists:write
      - mpim:history
      - mpim:read
      - mpim:write
      - reactions:read
      - reactions:write
      - search:read.files
      - search:read.im
      - search:read.mpim
      - search:read.private
      - search:read.public
      - search:read.users
      - users:read
      - users:read.email
      - users.profile:read
      - users.profile:write
settings:
  event_subscriptions:
    user_events:
      - message.channels
      - message.groups
      - message.im
      - message.mpim
  interactivity:
    is_enabled: false
  org_deploy_enabled: false
  socket_mode_enabled: true
  token_rotation_enabled: false
`;

export function SlackAppTemplate({ name, onClose }: { name: string; onClose: () => void }) {
    const manifest = slackAppManifest(name);

    const copy = async () => {
        await navigator.clipboard.writeText(manifest);
        notify({ message: getText(<Tlt id="connectors.slackApp.copied" />), kind: "ok" });
    };

    return (
        <ProjectsDialog labelledBy="sa-h" width={640} onClose={onClose}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl"><Tlt id="connectors.title" /></span>
                    <h2 id="sa-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id="connectors.slackApp.title" /></h2>
                </div>
                <button className="btn ghost" type="button" aria-label={getText(<Tlt id="connectors.slackApp.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>
                    <Icon name="close" size={16} />
                </button>
            </div>
            <ol className="help" style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>
                <li><Tlt id="connectors.slackApp.step1" /></li>
                <li><Tlt id="connectors.slackApp.step2" /></li>
                <li><Tlt id="connectors.slackApp.stepMcp" /></li>
                <li><Tlt id="connectors.slackApp.step3" /></li>
                <li><Tlt id="connectors.slackApp.step4" /></li>
                <li><Tlt id="connectors.slackApp.step5" /></li>
            </ol>
            <pre className="code" style={{ margin: 0, maxHeight: 360, overflow: "auto" }}>{manifest}</pre>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="connectors.slackApp.close" /></button>
                <button className="btn primary" type="button" onClick={copy} autoFocus><Tlt id="connectors.slackApp.copy" /></button>
            </div>
        </ProjectsDialog>
    );
}

//-- The app-level token that opens Socket Mode (xapp-…), sealed in this browser for the company key and the agents
//-- allowed to use the connector: the platform never reads it.
export function SlackAppTokenDialog({ connector, onDone, onClose }: { connector: ConnectorInfo; onDone: (updated: ConnectorInfo) => void; onClose: () => void }) {
    const [token, setToken] = useState("");
    const [saving, setSaving] = useState(false);
    const valid = SLACK_APP_TOKEN.test(token.trim());

    const save = async () => {
        if (!valid || saving) return;
        setSaving(true);
        try {
            const secret: ConnectorListenerSecret = { appToken: token.trim() };
            const updated = await getAPI(ConnectorApi).update(connector.id, { secret: await sealConnector(connector.ref, "secret", secret) });
            if (!updated) return;
            notify({ message: getText(<Tlt id="connectors.slackToken.saved" />), kind: "ok" });
            onDone(updated);
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="st-h" width={520} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl">{connector.name}</span>
                <h2 id="st-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}><Tlt id="connectors.slackToken.title" /></h2>
            </div>
            <div className="f">
                <label className="lbl" htmlFor="st-token"><Tlt id="connectors.slackToken.label" /></label>
                <input className="fin" id="st-token" type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" aria-describedby="st-hint" style={{ fontFamily: '"JetBrains Mono", monospace' }} autoFocus />
                {token.trim() && !valid ? (
                    <span className="help" id="st-hint" role="alert" style={{ color: "var(--danger)" }}><Tlt id="connectors.slackToken.invalid" /></span>
                ) : (
                    <span className="help" id="st-hint"><Tlt id="connectors.slackToken.hint" /></span>
                )}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="connectors.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!valid || saving}><Tlt id="connectors.slackToken.save" /></button>
            </div>
        </ProjectsDialog>
    );
}
