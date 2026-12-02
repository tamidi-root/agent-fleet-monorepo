import { getText, Tlt } from "@clairejs/react";
import { Icon } from "ui";

import { notify } from "../helpers/notify";
import { ProjectsDialog } from "./projects-common";

//-- A Slack app for the company's workspace (design/connectors-plan.md §6.3): Socket Mode, so the listener on the
//-- company's own computer gets messages over an outbound connection, with no public endpoint. Pasted into Slack's
//-- "Create from a manifest" (api.slack.com/apps). Keep it an internal app: Slack's MCP server refuses unlisted ones.
const slackAppManifest = (name: string) => `display_information:
  name: ${JSON.stringify(name.slice(0, 35))}
  description: The company's AI agents on Slack, in real time
features:
  app_home:
    home_tab_enabled: false
    messages_tab_enabled: true
    messages_tab_read_only_enabled: false
  bot_user:
    display_name: ${JSON.stringify(name.slice(0, 80))}
    always_online: true
oauth_config:
  scopes:
    bot:
      - app_mentions:read
      - channels:history
      - channels:read
      - chat:write
      - files:read
      - groups:history
      - groups:read
      - im:history
      - im:read
      - mpim:history
      - mpim:read
      - reactions:write
      - users:read
    #-- what Slack's MCP server (mcp.slack.com) needs, on each agent's own user token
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
settings:
  event_subscriptions:
    bot_events:
      - app_mention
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
                <li><Tlt id="connectors.slackApp.step3" /></li>
            </ol>
            <pre className="code" style={{ margin: 0, maxHeight: 360, overflow: "auto" }}>{manifest}</pre>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="connectors.slackApp.close" /></button>
                <button className="btn primary" type="button" onClick={copy} autoFocus><Tlt id="connectors.slackApp.copy" /></button>
            </div>
        </ProjectsDialog>
    );
}
