import { AbstractModel, Column, DataType, Enum, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import { Tenant } from "./tenant";

export enum ComputerKind {
    DOCKER = "DOCKER", //-- Docker host
    KUBERNETES = "KUBERNETES",
    ECS = "ECS",
    SSH = "SSH", //-- dedicated machine
}

//-- Lifecycle of a computer (docs/computer-registration.md §3):
//-- INVITED → ONLINE ⇄ OFFLINE → REMOVED → DELETED, and INVITED → DELETED when cancelled or expired.
export enum ComputerStatus {
    INVITED = "INVITED", //-- created by Add computer; its registration token is not used yet
    ONLINE = "ONLINE",
    OFFLINE = "OFFLINE", //-- no heartbeat for a while
    REMOVED = "REMOVED", //-- removed by the owner; the machine has not confirmed its cleanup yet
    DELETED = "DELETED", //-- final: hidden from the tenant, kept for billing and analytics
}

//-- why a computer reached DELETED
export enum ComputerEndReason {
    CANCELLED = "CANCELLED", //-- invitation cancelled
    EXPIRED = "EXPIRED", //-- token expired unused
    REMOVED = "REMOVED", //-- removed, and the machine confirmed its cleanup
    FORGOTTEN = "FORGOTTEN", //-- removed, the machine never confirmed; the owner forgot it
}

//-- Statuses a tenant sees; DELETED computers are hidden.
export const VISIBLE_COMPUTER_STATUSES = [ComputerStatus.INVITED, ComputerStatus.ONLINE, ComputerStatus.OFFLINE, ComputerStatus.REMOVED];

//-- Name pattern and registration token constants are in ../host-protocol.

//-- One fleet-host registration (an abstract computer: a physical machine can hold several). Agent laptops run
//-- on it, one agent at a time. Tenant property. Never hard-deleted: audit and billing refer to its id.
@Model()
@Index([["tenantId", 1]])
//-- names are unique among active computers only (`active` is unset once removed)
@Index(
    [
        ["tenantId", 1],
        ["name", 1],
    ],
    { unique: true, ifExist: ["active"] },
)
@Index([["tokenHash", 1]], { unique: true, ifExist: ["tokenHash"] })
export class Computer extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "Cleared once the computer is DELETED", textLength: 64 })
    name?: string;

    @Column({ description: "Set while INVITED, ONLINE or OFFLINE; makes the name unique among active computers" })
    active?: boolean;

    @Column({ description: "Set at registration", ...Enum(ComputerKind) })
    kind?: ComputerKind;

    @Column({ isRequired: true, ...Enum(ComputerStatus) })
    status!: ComputerStatus;

    @Column({ ...Enum(ComputerEndReason) })
    endReason?: ComputerEndReason;

    @Column({ description: "User id of the member who added it" })
    createdBy?: string;

    //-- registration token: only the hash is kept, cleared once used
    @Column({ description: "sha256 of the registration token" })
    tokenHash?: string;

    @Column({ textLength: 4 })
    tokenLast4?: string;

    @Column({ isTimestamp: true })
    tokenExpiresAt?: number;

    //-- identity: the private key never leaves the machine
    @Column({ description: "Ed25519 public key (SPKI DER, base64)", textLength: 256 })
    publicKey?: string;

    @Column({ description: "Timestamp of the last accepted sign-in; older ones are replays", isTimestamp: true })
    lastAuthTs?: number;

    @Column({ description: "Agent whose laptop runs here (one at a time)" })
    agentId?: string;

    @Column({ description: "The one-time registration secret, sealed for the tenant key; cleared once the key is pinned", dataType: DataType.OBJECT })
    keySecret?: Envelope;

    @Column({ description: "The computer's X25519 key that agent keys are sealed to (raw, base64url)", textLength: 64 })
    encryptionPublicKey?: string;

    @Column({ description: "HMAC of that key with the registration secret: made on this computer (base64url)", textLength: 64 })
    encryptionKeyProof?: string;

    @Column({ description: "The tenant key's signature pinning that key (base64url)", textLength: 128 })
    encryptionKeyEndorsement?: string;

    @Column({ textLength: 32 })
    fleetHostVersion?: string;

    //-- facts reported at registration (the whole machine)
    @Column({ textLength: 64 })
    os?: string;

    @Column({ textLength: 32 })
    arch?: string;

    @Column({})
    cores?: number;

    @Column({})
    memoryGb?: number;

    @Column({})
    diskTotalGb?: number;

    @Column({ description: "Container runtime found, e.g. docker or podman", textLength: 32 })
    containerRuntime?: string;

    @Column({ description: "Rootless containers are possible" })
    rootless?: boolean;

    @Column({ description: "Can run a browser" })
    browser?: boolean;

    @Column({ description: "Can run Docker inside a laptop" })
    dockerInSandbox?: boolean;

    //-- live metrics from heartbeats (the machine's usage)
    @Column({ floating: true })
    cpuPct?: number;

    @Column({ floating: true })
    ramPct?: number;

    @Column({ floating: true })
    diskUsedGb?: number;

    @Column({ isTimestamp: true })
    lastSeenAt?: number;

    //-- lifecycle dates
    @Column({ isTimestamp: true })
    registeredAt?: number;

    @Column({ isTimestamp: true })
    removedAt?: number;

    @Column({ description: "When the machine acknowledged its removal", isTimestamp: true })
    cleanupAckAt?: number;

    @Column({ isTimestamp: true })
    deletedAt?: number;
}
