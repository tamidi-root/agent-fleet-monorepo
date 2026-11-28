import { Role } from "./roles";

//-- One mapping for every agent and computer state shown in the UI (design system · Status).
export enum AgentStatus {
    NO_COMPUTER = "NO_COMPUTER", //-- hired, waiting for a computer; messages queue in its inbox
    EQUIPPING = "EQUIPPING", //-- getting a computer
    AVAILABLE = "AVAILABLE",
    WORKING = "WORKING",
    REVIEWING = "REVIEWING",
    SLEEPING = "SLEEPING",
    RETURNING = "RETURNING", //-- handing back its computer
    ACTION = "ACTION", //-- needs something from the owner (approval, onboarding step)
    OFFLINE = "OFFLINE",
    RETIRED = "RETIRED",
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

//-- Model alias per role, routed by the tenant's model gateway (design notes §3).
export const ROLE_MODEL_ALIAS: Record<Role, string> = {
    [Role.SECRETARY]: "sec-strong",
    [Role.PROJECT_MANAGER]: "pm-strong",
    [Role.ENGINEER]: "eng-default",
};

export enum ComputerSize {
    SMALL = "SMALL", //-- 2 vCPU · 4 GB
    STANDARD = "STANDARD", //-- 4 vCPU · 8 GB
    LARGE = "LARGE", //-- 8 vCPU · 16 GB
}

export const COMPUTER_SIZES: Record<ComputerSize, { vcpu: number; memoryGb: number }> = {
    [ComputerSize.SMALL]: { vcpu: 2, memoryGb: 4 },
    [ComputerSize.STANDARD]: { vcpu: 4, memoryGb: 8 },
    [ComputerSize.LARGE]: { vcpu: 8, memoryGb: 16 },
};

//-- Default monthly budget for a new agent, in cents, until the company sets its own.
export const DEFAULT_AGENT_BUDGET_CENTS = 3000;
