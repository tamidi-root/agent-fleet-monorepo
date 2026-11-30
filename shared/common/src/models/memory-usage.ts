import { AbstractModel, Column, FK, Index, Model } from "@clairejs/core";

import { Tenant } from "./tenant";

//-- Platform storage measured once a day per company, for the monthly charge (first GB free).
@Model()
@Index(
    [
        ["tenantId", 1],
        ["day", 1],
    ],
    { unique: true },
)
export class MemoryUsage extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ description: "UTC day, YYYY-MM-DD", isRequired: true, textLength: 10 })
    day!: string;

    @Column({ isRequired: true })
    bytes!: number;
}
