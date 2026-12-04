import { getText, Tlt } from "@clairejs/react";
import { Icon } from "ui";

import { notify } from "../helpers/notify";
import { ProjectsDialog } from "./projects-common";

//-- A Slack app for the company's workspace (design/connectors-plan.md §6.3), with no bot: every agent is a member with its
//-- own account and user token. No events and no Socket Mode: the fleet-host on each machine reads Slack for the agents it
//-- runs, with their own tokens (fleet-host chat/watch.ts), so there is no public endpoint and no app-level token.
//-- Pasted into Slack's "Create from a manifest" (api.slack.com/apps). Keep it an internal app: Slack's MCP server
//-- refuses unlisted ones, and an internal app keeps Slack's higher rate limits for reading history. Slack's MCP server must also be turned on for the app (Agents → Slack Model Context
//-- Protocol (MCP) Server): there is no manifest field for it, so it's a step of its own.
const slackAppManifest = (name: string) => `display_information:
  name: ${JSON.stringify(name.slice(0, 35))}
  description: The company's AI agents on Slack
oauth_config:
  scopes:
    #-- what Slack's MCP server (mcp.slack.com) and the machine's chat watch need, on each agent's own user token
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
      - search:read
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
  interactivity:
    is_enabled: false
  org_deploy_enabled: false
  socket_mode_enabled: false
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
