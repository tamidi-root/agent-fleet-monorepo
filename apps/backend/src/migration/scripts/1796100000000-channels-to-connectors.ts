import assert from "assert";
import { randomBytes } from "node:crypto";
import type { ClientSession, Connection } from "mongoose";

import { catalogEntry, ConnectorAuth, ConnectorStatus, Role } from "common";

//-- Project channels become connectors (design/connectors-plan.md §8). Per company, one connector per channel provider
//-- it uses, with the catalog's defaults; its sealed details start empty (only the owner's browser can seal them, so
//-- the owner completes them on the Connectors page). Each channel becomes a project's connector with the same sealed
//-- settings, marked as sealed under the channel's context until the browser re-seals them.
const CATALOG_OF: Record<string, string> = { SLACK: "slack", GOOGLE_CHAT: "google-chat", GITHUB: "github", AZURE_DEVOPS: "azure-devops" };
const NAME_OF: Record<string, string> = { SLACK: "Slack", GOOGLE_CHAT: "Google Chat", GITHUB: "GitHub", AZURE_DEVOPS: "Azure DevOps" };

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        const now = new Date();
        const channels = await connection.db.collection("projectchannel").find({}, { session }).toArray();
        const made = new Map<string, unknown>();

        for (const channel of channels) {
            const entry = catalogEntry(CATALOG_OF[String(channel.channelType)] || "");
            if (!entry) continue;
            const key = `${channel.tenantId}/${entry.kind}`;
            let connectorId = made.get(key);
            if (!connectorId) {
                const existing = await connection.db.collection("connector").findOne({ tenantId: channel.tenantId, kind: entry.kind, status: { $ne: ConnectorStatus.REMOVED } }, { session });
                connectorId =
                    existing?._id ??
                    (
                        await connection.db.collection("connector").insertOne(
                            {
                                tenantId: channel.tenantId,
                                ref: randomBytes(16).toString("base64url").slice(0, 22),
                                name: NAME_OF[String(channel.channelType)],
                                kind: entry.kind,
                                catalogId: entry.id,
                                scope: entry.scope,
                                auth: ConnectorAuth.PER_AGENT,
                                status: ConnectorStatus.ACTIVE,
                                secretaryAccess: entry.access[Role.SECRETARY],
                                pmAccess: entry.access[Role.PROJECT_MANAGER],
                                engineerAccess: entry.access[Role.ENGINEER],
                                createdAt: now,
                                lastModified: now,
                            },
                            { session },
                        )
                    ).insertedId;
                made.set(key, connectorId);
            }
            await connection.db.collection("projectconnector").insertOne(
                {
                    tenantId: channel.tenantId,
                    projectId: channel.projectId,
                    connectorId,
                    settings: channel.channelConfiguration,
                    legacyChannel: true,
                    createdAt: channel.createdAt ?? now,
                    lastModified: now,
                },
                { session },
            );
        }
        //-- moved: emptied in the same transaction (a drop would run outside it and could lose data on a rollback)
        await connection.db.collection("projectchannel").deleteMany({}, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);
        //-- the channels come back from the legacy project connectors (their settings are still channel-sealed)
        const items = await connection.db.collection("projectconnector").find({ legacyChannel: true }, { session }).toArray();
        for (const item of items) {
            const connector = await connection.db.collection("connector").findOne({ _id: item.connectorId }, { session });
            if (!connector) continue;
            await connection.db
                .collection("projectchannel")
                .insertOne({ tenantId: item.tenantId, projectId: item.projectId, channelType: connector.kind, status: "PENDING", channelConfiguration: item.settings, createdAt: item.createdAt, lastModified: new Date() }, { session });
            await connection.db.collection("projectconnector").deleteOne({ _id: item._id }, { session });
        }
    },
};
