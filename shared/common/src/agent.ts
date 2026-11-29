import { Role } from "./roles";

//-- One mapping for every agent and computer state shown in the UI (design system · Status).
export enum AgentStatus {
    NO_COMPUTER = "NO_COMPUTER", //-- hired, waiting for a computer; messages queue in its inbox
    EQUIPPING = "EQUIPPING", //-- getting a computer
    AVAILABLE = "AVAILABLE",
    WORKING = "WORKING",
    REVIEWING = "REVIEWING",
    SLEEPING = "SLEEPING",
    RETURNING = "RETURNING", //-- winding down before its computer is taken back
    ACTION = "ACTION", //-- needs something from the owner (approval, onboarding step)
    OFFLINE = "OFFLINE",
    DEACTIVATING = "DEACTIVATING", //-- winding down before it is deactivated
    DEACTIVATED = "DEACTIVATED", //-- keeps its computer and projects; gets no projects, tasks or computer
    DELETED = "DELETED", //-- removed from the team; the record stays for billing and audit
}

//-- Agents that take no new project, task or computer.
export const INACTIVE_AGENT_STATUSES = [AgentStatus.DEACTIVATING, AgentStatus.DEACTIVATED];

export const isAgentInactive = (status: AgentStatus) => INACTIVE_AGENT_STATUSES.includes(status);

//-- Why an agent is winding down: it finishes its current step, pushes its work, writes its handoff and syncs
//-- its memory, then the step completes. Take back and deactivate share it.
export enum WindDownIntent {
    TAKE_BACK = "TAKE_BACK", //-- then its computer is taken back
    DEACTIVATE = "DEACTIVATE", //-- then it is deactivated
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

//-- Default monthly budget for a new agent, in cents, until the company sets its own.
export const DEFAULT_AGENT_BUDGET_CENTS = 3000;
