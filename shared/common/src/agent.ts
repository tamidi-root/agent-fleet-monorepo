import { Role } from "./roles";

//-- Status lifecycle (design notes §7).
export enum AgentStatus {
    ONBOARDING = "onboarding",
    AVAILABLE = "available",
    BUSY = "busy",
    UNAVAILABLE = "unavailable",
    SUSPENDED = "suspended",
    RETIRED = "retired",
}

export interface AgentRef {
    tenantId: string;
    agentId: string;
    role: Role;
}

//-- A skill pinned at a version, e.g. `backend@3`.
export interface SkillRef {
    id: string;
    version: number;
}
