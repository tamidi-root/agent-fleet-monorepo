import { AbstractModel, Column, Enum, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";

export enum ComputerKind {
    DOCKER = "DOCKER", //-- Docker host
    KUBERNETES = "KUBERNETES",
    ECS = "ECS",
    SSH = "SSH", //-- dedicated machine
}

export enum ComputerStatus {
    ONLINE = "ONLINE",
    OFFLINE = "OFFLINE",
}

//-- A machine registered with fleet-host. Agent laptops run on it. Tenant property.
@Model()
@Index([["tenantId", 1]])
export class Computer extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, textLength: 64 })
    name!: string;

    @Column({ isRequired: true, ...Enum(ComputerKind) })
    kind!: ComputerKind;

    @Column({ textLength: 64 })
    os?: string;

    @Column({ textLength: 32 })
    arch?: string;

    @Column({})
    cores?: number;

    @Column({ description: "Laptop slots in total" })
    slots?: number;

    @Column({ description: "Can run a browser" })
    browser?: boolean;

    @Column({ description: "Can run Docker inside a laptop" })
    dockerInSandbox?: boolean;

    @Column({})
    cpuPct?: number;

    @Column({})
    ramPct?: number;

    @Column({})
    diskUsedGb?: number;

    @Column({})
    diskTotalGb?: number;

    @Column({ isRequired: true, ...Enum(ComputerStatus) })
    status!: ComputerStatus;

    @Column({ isTimestamp: true })
    lastSeenAt?: number;
}
