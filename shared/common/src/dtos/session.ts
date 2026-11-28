import { AccessToken, Data, DataType, Enum, Field } from "@clairejs/core";

import { IdentityProvider } from "../models/user";

@Data()
export class CreateSessionBody {
    @Field({ ...Enum(IdentityProvider), isRequired: true })
    provider!: IdentityProvider;

    @Field({ description: "Provider credentials: [Google ID token]", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    data!: string[];
}

@Data()
export class RefreshSessionBody {
    @Field({ description: "The issued refresh token", isRequired: true })
    refreshToken!: string;
}

@Data()
export class CreateSessionResponse {
    @Field({ description: "Access token" })
    accessToken?: AccessToken;
}

//-- platform admin: a Google account whose email is SystemSetting.ADMIN_EMAIL
@Data()
export class CreateAdminSessionBody {
    @Field({ description: "Google ID token", isRequired: true })
    idToken!: string;
}

@Data()
export class CreateAdminSessionResponse {
    @Field({ description: "Access token, only when the account is the platform admin" })
    accessToken?: AccessToken;

    @Field({ description: "Email of the account that signed in" })
    email?: string;

    @Field({ description: "The account is not the platform admin" })
    notAdmin?: boolean;
}

@Data()
export class GetAdminSessionResponse {
    @Field({ isRequired: true })
    email!: string;
}
