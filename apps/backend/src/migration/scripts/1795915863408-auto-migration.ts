import assert from "assert";
import type { Connection, ClientSession } from "mongoose";

export default {
    up: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("computer.cpuPct");
        await Promise.resolve("computer.ramPct");
        await Promise.resolve("computer.diskUsedGb");
    },
    down: async (connection: Connection, session: ClientSession) => {
        assert.ok(connection.db);

        await Promise.resolve("computer.diskUsedGb");
        await Promise.resolve("computer.ramPct");
        await Promise.resolve("computer.cpuPct");
    },
};
