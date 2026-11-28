//-- Drops the e2e database so every run starts from the first migration (which seeds ADMIN_EMAIL etc).
import { MongoClient } from "mongodb";

const uri = process.env.DB_CONNECTION;
if (!uri || !uri.includes("e2e")) {
    throw new Error(`refusing to drop a non-e2e database: ${uri}`);
}

const client = await MongoClient.connect(uri);
await client.db().dropDatabase();
await client.close();
console.log("e2e database reset");
