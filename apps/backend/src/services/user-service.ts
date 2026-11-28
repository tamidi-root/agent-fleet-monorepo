import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import { User } from "common";

import type { Identity } from "./identity/abstract-identity-service";

@Register()
export class UserService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    //-- first sign-in creates the user; later sign-ins refresh the profile from Google
    async upsertFromIdentity(identity: Identity, tx: ITransaction) {
        const profile = {
            email: identity.metadata?.email || "",
            displayName: identity.metadata?.displayName,
            avatar: identity.metadata?.avatar,
        };

        const existing = await this.db.use(User, tx).getOne({ _eq: { userId: identity.id } });

        if (!existing) {
            return await this.db.use(User, tx).createOne({ userId: identity.id, ...profile });
        }

        await this.db.use(User, tx).updateById(existing.id, profile);
        return { ...existing, ...profile };
    }
}
