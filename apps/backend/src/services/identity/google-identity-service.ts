import { AbstractModel, Column, Index, Injectable, Model } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";

import { IdentityProvider } from "common";

import { Errors } from "../../utils/errors";

import {
    AbstractIdentityService,
    AuthMethod,
    type Credentials,
    type IdentityAuthenticationResponse,
    type PermissionDetailResponse,
} from "./abstract-identity-service";
import { GoogleTokenVerifier } from "./google-token-verifier";

@Model()
@Index([["googleId", 1]], { unique: true })
export class GoogleIdentity extends AbstractModel {
    @Column({ isRequired: true })
    googleId!: string;

    @Column({ isRequired: true })
    email!: string;
}

//-- Identities live in this backend (as SelfHostIdentityService in myshop-v2), one per Google account.
@Injectable()
export class GoogleIdentityService extends AbstractIdentityService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly googleTokenVerifier: GoogleTokenVerifier,
    ) {
        super();
    }

    async getIdentityFromCredentials(credentials: Credentials): Promise<IdentityAuthenticationResponse> {
        if (credentials.method !== AuthMethod.OIDC || credentials.provider !== IdentityProvider.GOOGLE) {
            throw Errors.BAD_USER_INPUT("Unsupported sign-in method");
        }

        const profile = await this.googleTokenVerifier.verify(credentials.idToken);

        let record = await this.db.use(GoogleIdentity).getOne({ _eq: { googleId: profile.sub } });

        if (!record) {
            record = await this.db.use(GoogleIdentity).createOne({ googleId: profile.sub, email: profile.email });
        } else if (record.email !== profile.email) {
            await this.db.use(GoogleIdentity).updateById(record.id, { email: profile.email });
        }

        return {
            authenticated: true,
            identity: {
                id: record.id,
                metadata: { email: profile.email, displayName: profile.name, avatar: profile.picture },
            },
        };
    }

    //-- Access is decided per endpoint (session scope, tenant membership), not by RBAC permissions.
    async getPermissionDetail(_id: string, _permissionId: string): Promise<PermissionDetailResponse> {
        return { isSuperUser: true };
    }
}
