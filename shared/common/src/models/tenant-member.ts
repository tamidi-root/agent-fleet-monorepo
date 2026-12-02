import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";
import { User } from "./user";

export enum TenantMemberRole {
    OWNER = "OWNER",
    ADMIN = "ADMIN",
}

//-- A person's access to a company. One user can belong to several companies.
@Model()
@Index([["userId", 1]])
@Index(
    [
        ["tenantId", 1],
        ["userId", 1],
    ],
    { unique: true },
)
export class TenantMember extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: User }) })
    userId!: string;

    @Column({ isRequired: true, ...Enum(TenantMemberRole) })
    role!: TenantMemberRole;

    @Column({ description: "When this member last looked at Need attention: newer open items are unread", isTimestamp: true })
    attentionSeenAt?: number;
}
