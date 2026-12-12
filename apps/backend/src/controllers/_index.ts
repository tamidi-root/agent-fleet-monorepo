import "./security/authorizer-provider";

import "./system-controller";
import "./session-controller";
import "./user-controller";
import "./tenant-controller";
import "./upload-controller";
import "./payment-callback-controller";

//-- console, company-scoped
import "./agent-controller";
import "./agent-memory-controller";
import "./project-controller";
import "./company-settings-controller";
import "./activity-controller";
import "./agent-key-controller";
import "./chat-controller";
import "./team-chat-controller";
import "./task-controller";
import "./connector-controller";
import "./agent-channel-controller";
import "./agent-mailbox-controller";
import "./agent-git-controller";
import "./project-secret-controller";
import "./knowledge-controller";
import "./company-skill-controller";
import "./billing-controller";

//-- fleet-host on tenant machines (registration token once, then the computer key)
import "./host-controller";
//-- agents on those machines (one agent session each): the memory API; and the memory stack's SNS events
import "./agent-runtime-controller";
import "./agent-loop-controller";
import "./agent-job-controller";
import "./connector-runtime-controller";
import "./memory-layer-controller";
//-- the platform as MCP tools for agents (endpoints marked @McpTool)
import "./agent-mcp-controller";
import "./platform-tools-controller";

//-- the console's live events (wss.<domain>)
import "./socket/events-socket-controller";
//-- an agent's browser handed over to a person (remote control)
import "./socket/browser-socket-controller";

//-- scheduled jobs
import "./jobs/computer-job-controller";
import "./jobs/memory-job-controller";
import "./jobs/task-job-controller";
import "./jobs/billing-job-controller";

//-- platform admin
import "./admin/admin-session-controller";
import "./admin/admin-controller";
import "./admin/admin-billing-controller";
import "./admin/admin-bills-controller";
import "./admin/admin-payments-controller";
import "./admin/admin-platform-tokens-controller";

//-- every request's answer (Cache-Control, a valid status)
import "./http-request-handler";
