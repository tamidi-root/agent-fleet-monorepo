import { Data, DataType, ElementDto, Field } from "@clairejs/core";

import { KeyLocker } from "../crypto/tenant-key";

@Data()
export class TenantKeyInfo {
    @Field({ isRequired: true, textLength: 64 })
    fingerprint!: string;

    @Field({ isRequired: true, textLength: 64 })
    encryptionPublicKey!: string;

    @Field({ isRequired: true, textLength: 64 })
    signingPublicKey!: string;

    @Field({ isRequired: true, ...ElementDto(KeyLocker), vectorProps: { elementDataType: DataType.OBJECT, minLength: 1, maxLength: 16 } })
    lockers!: KeyLocker[];
}

@Data()
export class TenantKeyResponse {
    @Field({ description: "Unset until the owner sets up the key", ...ElementDto(TenantKeyInfo) })
    key?: TenantKeyInfo;
}

@Data()
export class AddKeyLockerBody {
    @Field({ description: "A passkey's locker for the same key", isRequired: true, ...ElementDto(KeyLocker) })
    locker!: KeyLocker;
}
