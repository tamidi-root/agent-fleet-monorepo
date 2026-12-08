import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

//-- Where a project runs is project knowledge (environments, services, endpoints, how to test, in the ontology), not a
//-- platform list of URLs: the list goes. The one permission it held stays: the tenant owner let the PM test production.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("project")
            .updateMany({ environments: { $elemMatch: { name: "production", pmMayTest: true } } }, { $set: { pmMayTestProduction: true } }, { session });
        await connection.db.collection("project").updateMany({}, { $unset: { environments: 1 } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("project").updateMany({}, { $unset: { pmMayTestProduction: 1 } }, { session });
        await Promise.resolve("project.environments");
    },
};
