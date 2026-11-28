import { Register } from "@clairejs/core";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

import { config } from "../../config/config";
import { Errors } from "../../utils/errors";

const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"];

export interface GoogleProfile {
    sub: string;
    email: string;
    name?: string;
    picture?: string;
}

interface GoogleIdTokenPayload extends JWTPayload {
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
}

//-- Verifies ID tokens from Google Identity Services: signature (Google's published keys), issuer,
//-- audience (our OAuth client id), expiry, and a verified email.
@Register()
export class GoogleTokenVerifier {
    private jwks?: ReturnType<typeof createRemoteJWKSet>;

    private getKeys() {
        this.jwks ??= createRemoteJWKSet(new URL(config.GOOGLE_JWKS_URL));
        return this.jwks;
    }

    async verify(idToken: string): Promise<GoogleProfile> {
        let payload: GoogleIdTokenPayload;

        try {
            ({ payload } = await jwtVerify<GoogleIdTokenPayload>(idToken, this.getKeys(), {
                issuer: GOOGLE_ISSUERS,
                audience: config.GOOGLE_CLIENT_ID,
            }));
        } catch {
            throw Errors.INVALID_CREDENTIALS("Google sign-in could not be verified");
        }

        if (!payload.sub || !payload.email || payload.email_verified !== true) {
            throw Errors.INVALID_CREDENTIALS("Google account has no verified email");
        }

        return {
            sub: payload.sub,
            email: payload.email.toLowerCase(),
            name: payload.name,
            picture: payload.picture,
        };
    }
}
