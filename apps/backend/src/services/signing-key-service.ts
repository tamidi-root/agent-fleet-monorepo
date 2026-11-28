import { AbstractModel, Column, Model, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import crypto from "crypto";

import { config } from "../config/config";

//-- Backend-only: never exposed through any DTO.
@Model()
export class SigningKey extends AbstractModel {
    @Column({ isRequired: true })
    secret!: string;
}

//-- The secret sessions are signed with: JWT_SECRET when the environment provides it, otherwise one
//-- generated on first use and kept in the database (so a deploy works before the secret is set).
@Register()
export class SigningKeyService {
    private secret?: Promise<string>;

    constructor(private readonly db: AbstractDbAdapter) {}

    getSecret() {
        this.secret ??= this.resolve().catch((err) => {
            this.secret = undefined;
            throw err;
        });
        return this.secret;
    }

    private async resolve() {
        if (config.JWT_SECRET) {
            return config.JWT_SECRET;
        }

        const existing = await this.db.use(SigningKey).getOne({}, { order: [{ createdAt: "asc" }] });
        if (existing) {
            return existing.secret;
        }

        await this.db.use(SigningKey).createOne({ secret: crypto.randomBytes(48).toString("base64url") });
        //-- two cold starts may race: the oldest key wins for everyone
        return (await this.db.use(SigningKey).getOne({}, { order: [{ createdAt: "asc" }] }))!.secret;
    }
}
