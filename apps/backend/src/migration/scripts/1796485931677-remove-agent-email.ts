import assert from "assert";
import type { ClientSession, Connection } from "mongoose";

//-- Agents have no email (design/no-agent-email-plan.md §1): the agent's address and mailbox password, the company's
//-- email domain (it existed only for those mailboxes) and the email thread of work given by email all go, with their
//-- unique indexes. Work still open that was given by email stays as it is; no report goes back by email.
export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agent")
            .dropIndex("tenantId:1-email:1")
            .catch(() => console.log("Index not exists: agent->tenantId:1-email:1"));
        await connection.db
            .collection("tenant")
            .dropIndex("emailDomain:1")
            .catch(() => console.log("Index not exists: tenant->emailDomain:1"));

        await connection.db
            .collection("agent")
            .updateMany({}, { $unset: { email: "", hasEmailPassword: "", emailSecret: "" } }, { session });
        await connection.db.collection("tenant").updateMany({}, { $unset: { emailDomain: "" } }, { session });
        await connection.db
            .collection("task")
            .updateMany({ emailThread: { $exists: true } }, { $unset: { emailThread: "" } }, { session });
    },
    //-- the indexes come back; the addresses, passwords and domains can't
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db
            .collection("agent")
            .createIndex(
                { tenantId: 1, email: 1 },
                { name: "tenantId:1-email:1", unique: true, partialFilterExpression: { email: { $exists: true } } },
            );
        await connection.db
            .collection("tenant")
            .createIndex(
                { emailDomain: 1 },
                { name: "emailDomain:1", unique: true, partialFilterExpression: { emailDomain: { $exists: true } } },
            );
    },
};
