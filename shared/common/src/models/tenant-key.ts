import { AbstractModel, Column, DataType, FK, Index, Model } from "@clairejs/core";

import type { KeyLocker } from "../crypto/tenant-key";
import { Tenant } from "./tenant";

//-- The company's tenant key (design/encryption-plan.md §2): public halves, and the private halves only as lockers
//-- the platform can't open (encrypted with the owner's passkey or recovery code). One per company, set at onboarding.
@Model()
@Index([["tenantId", 1]], { unique: true })
export class TenantKey extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "Key id in envelopes; pinned on each computer at registration", isRequired: true, textLength: 64 })
    fingerprint!: string;

    @Column({ description: "X25519 public key (raw, base64url)", isRequired: true, textLength: 64 })
    encryptionPublicKey!: string;

    @Column({ description: "Ed25519 public key (raw, base64url)", isRequired: true, textLength: 64 })
    signingPublicKey!: string;

    @Column({ description: "The private keys, encrypted per unlock method", isRequired: true, vectorProps: { elementDataType: DataType.OBJECT } })
    lockers!: KeyLocker[];

    @Column({ description: "User who set it up", isRequired: true })
    createdBy!: string;
}
