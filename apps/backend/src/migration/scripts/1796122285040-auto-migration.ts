import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("computer.keySecret");
        await Promise.resolve("computer.encryptionPublicKey");
        await Promise.resolve("computer.encryptionKeyProof");
        await Promise.resolve("computer.encryptionKeyEndorsement");
        await Promise.resolve("agentkey.sealedPrivate");

        //-- keys fleet-host made that wait for a pairing code: nothing confirms them any more (design/encryption-plan.md
        //-- §10); the owner's browser makes the agent's key once its computer is registered again with a computer key
        await connection.db
            .collection("agentkey")
            .updateMany({ status: "PENDING" }, { $set: { status: "REVOKED", revokedAt: new Date() } }, { session });
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await connection.db.collection("agentkey").updateMany({}, { $unset: { sealedPrivate: 1 } }, { session });
        await connection.db
            .collection("computer")
            .updateMany({}, { $unset: { encryptionKeyEndorsement: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { encryptionKeyProof: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { encryptionPublicKey: 1 } }, { session });
        await connection.db.collection("computer").updateMany({}, { $unset: { keySecret: 1 } }, { session });
    },
};
