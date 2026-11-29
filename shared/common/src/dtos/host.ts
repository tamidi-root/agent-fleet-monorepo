import { Data, Enum, Field } from "@clairejs/core";

import { ComputerKind } from "../models/computer";

//-- Machine-facing API used by fleet-host (docs/computer-registration.md §7–§9).
//-- The registration token is used once; afterwards the computer proves itself with its Ed25519 key.

//-- Constants (signed messages, intervals, minimum version) are in ../host-protocol.

@Data()
export class RegisterPreviewBody {
    @Field({ isRequired: true, textLength: 64 })
    token!: string;
}

@Data()
export class RegisterPreviewResponse {
    @Field({ description: "The computer name chosen in the console", isRequired: true })
    name!: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;
}

@Data()
export class RegisterComputerBody {
    @Field({ isRequired: true, textLength: 64 })
    token!: string;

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
export class HeartbeatResponse {
    @Field({ description: "The computer was removed since sign-in", isRequired: true })
    removed!: boolean;
}

@Data()
export class HostOkResponse {
    @Field({ isRequired: true })
    ok!: boolean;
}
