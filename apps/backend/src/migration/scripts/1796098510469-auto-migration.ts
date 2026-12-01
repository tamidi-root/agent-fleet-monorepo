import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("connector").createIndex({ ref: 1 }, { name: "ref:1", unique: true });
        await connection.db
            .collection("connector")
            .createIndex({ tenantId: 1, status: 1 }, { name: "tenantId:1-status:1" });
        await connection.db.collection("projectconnector").createIndex({ connectorId: 1 }, { name: "connectorId:1" });
        await connection.db.collection("projectconnector").createIndex({ projectId: 1 }, { name: "projectId:1" });
        await connection.db
            .collection("agentconnection")
            .createIndex({ agentId: 1, connectorId: 1 }, { name: "agentId:1-connectorId:1", unique: true });
        await connection.db
            .collection("agentconnection")
            .createIndex({ tenantId: 1, connectorId: 1 }, { name: "tenantId:1-connectorId:1" });
        //-- projectchannel is dropped by 1796100000000-channels-to-connectors, once its data is moved
        await Promise.resolve("connector");
        await Promise.resolve("projectconnector");
        await Promise.resolve("agentconnection");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agentconnection")
            .dropIndex("tenantId:1-connectorId:1")
            .catch((err) => console.log("Index not exists: agentconnection->tenantId:1-connectorId:1"));
        await connection.db
            .collection("agentconnection")
            .dropIndex("agentId:1-connectorId:1")
            .catch((err) => console.log("Index not exists: agentconnection->agentId:1-connectorId:1"));
        await connection.db
            .collection("projectconnector")
            .dropIndex("projectId:1")
            .catch((err) => console.log("Index not exists: projectconnector->projectId:1"));
        await connection.db
            .collection("projectconnector")
            .dropIndex("connectorId:1")
            .catch((err) => console.log("Index not exists: projectconnector->connectorId:1"));
        await connection.db
            .collection("connector")
            .dropIndex("tenantId:1-status:1")
            .catch((err) => console.log("Index not exists: connector->tenantId:1-status:1"));
        await connection.db
            .collection("connector")
            .dropIndex("ref:1")
            .catch((err) => console.log("Index not exists: connector->ref:1"));
        await connection.db.collection("agentconnection").drop();
        await connection.db.collection("projectconnector").drop();
        await connection.db.collection("connector").drop();
        await Promise.resolve("projectchannel");
    },
};
