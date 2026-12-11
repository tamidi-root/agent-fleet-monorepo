//-- The local platform the e2e drives: a test person in the local database and a console session for them, signed with
//-- the local backend's secret (apps/backend/.env). Local only: it refuses any database that isn't on localhost.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { MongoClient, ObjectId } = require(path.join(root, "node_modules/mongodb"));
const jwt = require(path.join(root, "node_modules/jsonwebtoken"));

export const backendEnv = () =>
    Object.fromEntries(
        readFileSync(path.join(root, "apps/backend/.env"), "utf8")
            .split("\n")
            .filter((line) => /^[A-Z_]+=/.test(line))
            .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );

export const database = async () => {
    const url = backendEnv().DB_CONNECTION;
    if (!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("the e2e runs only against a local database");
    const client = await MongoClient.connect(url);
    return { client, db: client.db() };
};

//-- a new person (one company per person), and a console session for them as the console keeps it
export const newOwner = async (label = "owner") => {
    const { client, db } = await database();
    try {
        const stamp = Date.now().toString(36);
        const email = `e2e-${label}-${stamp}@tamidi.test`;
        const id = new ObjectId();
        const userId = new ObjectId().toHexString();
        await db.collection("user").insertOne({ _id: id, userId, email, displayName: `E2E ${label}`, avatar: "", createdAt: new Date(), lastModified: new Date(), __v: 0 });
        const secret = backendEnv().JWT_SECRET;
        if (!secret) throw new Error("JWT_SECRET is not set in apps/backend/.env");
        const payload = { principalId: userId, id: id.toHexString(), email, scope: "agent-fleet-console" };
        const session = {
            token: jwt.sign(payload, secret, { audience: "agent-fleet-console", expiresIn: 12 * 3600 }),
            refreshToken: jwt.sign({ ...payload, refresh: true }, secret, { audience: "agent-fleet-console" }),
            expiration: Date.now() + 12 * 3600 * 1000,
        };
        return { email, userId: id.toHexString(), session };
    } finally {
        await client.close();
    }
};
