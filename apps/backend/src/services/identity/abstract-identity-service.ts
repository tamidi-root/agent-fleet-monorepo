export enum AuthMethod {
    OIDC = "OIDC",
}

export interface OIDCCredentials {
    method: AuthMethod.OIDC;
    provider: string;
    idToken: string;
}

export type Credentials = OIDCCredentials;

export interface Identity {
    id: string;
    metadata?: Record<string, string | undefined>;
}

export interface IdentityAuthenticationResponse {
    identity?: Identity;
    authenticated?: boolean;
}

export interface PermissionDetailResponse {
    isSuperUser?: boolean;
    permissions?: {
        conditions?: { conditionName: string; conditionValue: string }[];
    }[];
}

export abstract class AbstractIdentityService {
    /**
     * Return the identity that matches the credentials, creating it on first sign-in.
     * - `identity`: the identity that matches the credentials
     * - `authenticated`: true if the credentials pass authentication
     */
    abstract getIdentityFromCredentials(credentials: Credentials): Promise<IdentityAuthenticationResponse>;

    /**
     * Permissions the identity has within this backend.
     */
    abstract getPermissionDetail(id: string, permissionId: string): Promise<PermissionDetailResponse>;
}
