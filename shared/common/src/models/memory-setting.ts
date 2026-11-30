import { AbstractModel, Column, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";

//-- A memory configuration: where memory is stored and the embedding model it is built with (design/memory-settings-
//-- plan.md). The company points at its default (for agents set up from now on), each agent at the one it was set
//-- up with. The setting fields never change once saved: a change points at another record (an existing one with the
//-- same values, else a new one). Only the connection status of an AWS storage is updated in place.
@Model()
@Index(
    [
        ["tenantId", 1],
        ["settingKey", 1],
    ],
    { unique: true },
)
@Index([["connectionHash", 1]])
export class MemorySetting extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "Hash of the setting fields: one record per distinct configuration of a company", isRequired: true, textLength: 64 })
    settingKey!: string;

    //-- storage; unset = not chosen yet
    @Column({ description: "Memory storage provider: PLATFORM, AWS (GCP, AZURE, S3_COMPATIBLE later)" })
    provider?: string;

    @Column({ description: "Bucket (AWS)" })
    bucket?: string;

    @Column({ description: "Region" })
    location?: string;

    @Column({ description: "Role the platform assumes (AWS)" })
    principal?: string;

    @Column({ description: "KMS key ARN (AWS)" })
    extra?: string;

    //-- connection status of the storage (AWS: the stack that connected it); updated in place
    @Column({ description: "AWS stack that connected the storage", textLength: 512 })
    stackId?: string;

    @Column({ description: "Hash of the secret that stack holds; its Delete event must present it", textLength: 64 })
    connectionHash?: string;

    @Column({ description: "When the storage last passed the access test", isTimestamp: true })
    verifiedAt?: number;

    @Column({ description: "When the AWS stack that connected the storage was deleted", isTimestamp: true })
    disconnectedAt?: number;

    //-- embeddings
    @Column({ description: "Embedding source: LOCAL or PROVIDER", isRequired: true })
    embedSource!: string;

    @Column({ description: "AI provider used for embeddings (PROVIDER)" })
    embedProvider?: string;

    @Column({ description: "Embedding model id", isRequired: true, textLength: 128 })
    embedModel!: string;

    @Column({ description: "Embedding dimension", isRequired: true })
    embedDim!: number;
}
