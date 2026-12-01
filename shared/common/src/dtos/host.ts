import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";
import { AgentKeyStatus } from "../models/agent-key";
import { ComputerKind } from "../models/computer";

//-- Machine-facing API used by fleet-host (docs/computer-registration.md §7–§9).
//-- The registration token is used once; afterwards the computer proves itself with its Ed25519 key.

//-- Constants (signed messages, intervals, minimum version) are in ../host-protocol.

//-- The company's public tenant key: fleet-host checks it against the fingerprint pinned at registration
//-- (--tenant-key) and trusts nothing else (design/encryption-plan.md §2).
@Data()
export class HostTenantKey {
    @Field({ isRequired: true, textLength: 64 })
    fingerprint!: string;

    @Field({ isRequired: true, textLength: 64 })
    encryptionPublicKey!: string;

    @Field({ isRequired: true, textLength: 64 })
    signingPublicKey!: string;
}

@Data()
export class RegisterPreviewBody {
    @Field({ isRequired: true, textLength: 64 })
    token!: string;
}

@Data()
export class RegisterPreviewResponse {
    @Field({ description: "The computer name chosen in the console", isRequired: true })
    name!: string;

    @Field({ description: "The computer's id (its key's proof is bound to it)", isRequired: true })
    computerId!: string;

    @Field({ description: "The company's key, checked against --tenant-key before the token is used", ...ElementDto(HostTenantKey) })
    tenantKey?: HostTenantKey;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

@Data()
export class RegisterComputerBody {
    @Field({ isRequired: true, textLength: 64 })
    token!: string;

    @Field({ description: "The computer's X25519 key for agent keys (raw, base64url)", textLength: 64 })
    encryptionPublicKey?: string;

    @Field({ description: "computerKeyProof of it with the secret from the registration command", textLength: 64 })
    encryptionKeyProof?: string;

    @Field({ description: "Ed25519 public key, SPKI DER in base64", isRequired: true, textLength: 256 })
    publicKey!: string;

    @Field({ isRequired: true, textLength: 32 })
    version!: string;

    @Field({ ...Enum(ComputerKind) })
    kind?: ComputerKind;

    @Field({ textLength: 64 })
    os?: string;

    @Field({ textLength: 32 })
    arch?: string;

    @Field({})
    cores?: number;

    @Field({})
    memoryGb?: number;

    @Field({})
    diskTotalGb?: number;

    @Field({ textLength: 32 })
    containerRuntime?: string;

    @Field({})
    rootless?: boolean;

    @Field({})
    browser?: boolean;

    @Field({})
    dockerInSandbox?: boolean;
}

@Data()
export class RegisterComputerResponse {
    @Field({ isRequired: true })
    computerId!: string;

    @Field({ isRequired: true })
    name!: string;
}

//-- a request signed with the computer key: signature over HOST_*_MESSAGE(computerId, ts)
@Data()
export class SignedHostBody {
    @Field({ isRequired: true })
    computerId!: string;

    @Field({ description: "Milliseconds since epoch, within HOST_SIGNATURE_WINDOW_MS of the server", isRequired: true })
    ts!: number;

    @Field({ description: "Ed25519 signature, base64", isRequired: true, textLength: 128 })
    signature!: string;
}

@Data()
export class HostSessionBody {
    @Field({ isRequired: true })
    computerId!: string;

    @Field({ isRequired: true })
    ts!: number;

    @Field({ description: "Ed25519 signature over HOST_SESSION_MESSAGE, base64", isRequired: true, textLength: 128 })
    signature!: string;

    @Field({ isRequired: true, textLength: 32 })
    version!: string;
}

@Data()
export class HostSessionResponse {
    @Field({ description: "The computer was removed: no token, acknowledge and clean up", isRequired: true })
    removed!: boolean;

    @Field({ description: "Bearer token for heartbeat / unregister" })
    accessToken?: string;

    @Field({ isTimestamp: true })
    expiresAt?: number;

    @Field({ ...ElementDto(HostTenantKey) })
    tenantKey?: HostTenantKey;
}

@Data()
export class HeartbeatBody {
    @Field({ isRequired: true, textLength: 32 })
    version!: string;

    @Field({ floating: true })
    cpuPct?: number;

    @Field({ floating: true })
    ramPct?: number;

    @Field({ floating: true })
    diskUsedGb?: number;
}

@Data()
export class HostAgentKey {
    @Field({ isRequired: true, textLength: 64 })
    keyId!: string;

    @Field({ isRequired: true, ...Enum(AgentKeyStatus) })
    status!: AgentKeyStatus;

    @Field({ description: "The tenant key's signature over the key claim", textLength: 128 })
    endorsement?: string;

    @Field({ description: "X25519 public key (raw, base64url)", textLength: 64 })
    encryptionPublicKey?: string;

    @Field({ description: "Ed25519 public key (raw, base64url)", textLength: 64 })
    signingPublicKey?: string;

    @Field({ description: "The private halves, sealed to this computer's key by the owner's browser", ...ElementDto(Envelope) })
    sealedPrivate?: Envelope;
}

//-- an agent this computer runs, with its key (made by the owner's browser, sealed to this computer)
@Data()
export class HostAgent {
    @Field({ isRequired: true })
    agentId!: string;

    @Field({ description: "The newest key the platform has for this agent on this computer", ...ElementDto(HostAgentKey) })
    key?: HostAgentKey;
}

@Data()
export class HeartbeatResponse {
    @Field({ description: "The computer was removed since sign-in", isRequired: true })
    removed!: boolean;

    @Field({ description: "The agents given this computer", ...ElementDto(HostAgent), vectorProps: { elementDataType: DataType.OBJECT } })
    agents?: HostAgent[];

    @Field({ description: "The agent runtime image to run (a tag fleet-host pulls and follows); unset in development" })
    runtimeImage?: string;
}

@Data()
export class HostOkResponse {
    @Field({ isRequired: true })
    ok!: boolean;
}
