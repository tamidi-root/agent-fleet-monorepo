import { Data, DataType, ElementDto, Enum, Field, pick } from "@clairejs/core";

import { TenantMemberRole } from "../models/tenant-member";
import { User } from "../models/user";

@Data()
export class UserInfo extends pick(User, ["id", "email", "displayName", "avatar", "selectedLocale"]) {}

@Data()
export class UserCompany {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    slug!: string;

    @Field({ isRequired: true })
    name!: string;

    @Field({ isRequired: true })
    emailDomain!: string;

    @Field({ isRequired: true, ...Enum(TenantMemberRole) })
    role!: TenantMemberRole;

    @Field({ isRequired: true })
    agentCount!: number;
}

@Data()
export class GetCurrentUserResponse {
    @Field({ isRequired: true, ...ElementDto(UserInfo) })
    user!: UserInfo;

    @Field({ isRequired: true, ...ElementDto(UserCompany), vectorProps: { elementDataType: DataType.OBJECT } })
    companies!: UserCompany[];
}

@Data()
export class UpdateCurrentUserBody extends pick(User, ["selectedLocale"]) {}
