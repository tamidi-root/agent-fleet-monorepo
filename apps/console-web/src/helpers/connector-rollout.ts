import { getAPI } from "@clairejs/client";

import { AgentApi, catalogEntry, type ConnectorInfo, contentContext, randomBytes, Role, sealJson, TaskApi, type TaskContent, tenantRecipient, tenantWriter, toBase64Url } from "common";

import { loadCompanyKeys } from "./agent-keys";
import { unlockedKeys, unlockedTenantId } from "./keys";

//-- Rolling a connector out is ordinary work through the chain (design/connectors-plan.md §5): a request to the
//-- secretary, who orders it from the PMs, who give each member "connect with your own account". The proof of each
//-- connection is a recorded call to the connector: nothing here is specific to any tool.
export const askSecretaryToRollOut = async (connector: ConnectorInfo, projectNames: string[]) => {
    const team = await getAPI(AgentApi).listAgents();
    const secretary = team?.agents.find((agent) => agent.role === Role.SECRETARY);
    if (!secretary) return "noSecretary" as const;
    const keys = await loadCompanyKeys();
    const recipients = keys.recipientsOf([secretary.id]);
    if (!recipients.length) return "noKey" as const;

    const where = connector.scope === "COMPANY" ? "the whole company" : projectNames.length ? `the projects ${projectNames.join(", ")}` : "the projects it will be assigned to";
    const content: TaskContent = {
        summary: `Roll out the connector "${connector.name}" to ${where}`.slice(0, 300),
        outcome: [
            `Every agent allowed to use "${connector.name}" is connected with its own account, or has said why it can't`,
            `Each connection is proven by a recorded call to "${connector.name}"`,
            "The PMs know how the company uses it, and have passed that on to their members",
        ],
        context: [
            catalogEntry(connector.catalogId)?.guidance,
            `Access by role: secretary ${connector.secretaryAccess}, PM ${connector.pmAccess}, engineer ${connector.engineerAccess}.`,
            connector.auth === "SHARED" ? "A shared company credential: no sign-up needed." : "",
            "Each agent connects itself with connect_connector.",
        ]
            .filter(Boolean)
            .join(" "),
    };
    const ref = toBase64Url(randomBytes(16)).slice(0, 22);
    const envelope = await sealJson(content, { context: contentContext.task(unlockedTenantId(), ref, "content"), recipients: [tenantRecipient(unlockedKeys()), ...recipients], writer: tenantWriter(unlockedKeys()) });
    return (await getAPI(TaskApi).give({ ref, ownerAgentId: secretary.id, content: envelope })) ? ("sent" as const) : ("failed" as const);
};
