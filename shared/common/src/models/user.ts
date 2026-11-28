import { AbstractModel, Column, Index, Model } from "@clairejs/core";

export enum IdentityProvider {
    GOOGLE = "GOOGLE",
}

//-- A person who signs in to the console. Platform admins are not users: they sign in separately
//-- against SystemSetting.ADMIN_EMAIL and never get a User record.
@Model()
@Index([["userId", 1]], { unique: true })
@Index([["email", 1]])
export class User extends AbstractModel {
    @Column({ description: "Id of the identity this user signs in with", isRequired: true })
    userId!: string;

    @Column({ description: "Email from the identity provider", isRequired: true, textLength: 256 })
    email!: string;

    @Column({ description: "Display name from the identity provider", textLength: 128, allowNull: true })
    displayName?: string;

    @Column({ description: "Avatar url from the identity provider", textLength: 1024, allowNull: true })
    avatar?: string;

    @Column({ description: "Selected UI locale" })
    selectedLocale?: string;

    @Column({ description: "Whether this user is disabled by the platform" })
    disabled?: boolean;
}
