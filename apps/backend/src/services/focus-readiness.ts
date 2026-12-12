import { type Agent, AgentStatus, type FocusReadiness, type Project, ProjectStatus, Role, type TenantSetup } from "common";

type Member = Pick<Agent, "id" | "role" | "status" | "computerId">;
type Team = Pick<Project, "status" | "pmId" | "engineerIds">;

//-- not on the team anymore, or on its way out
const GONE = [AgentStatus.DEACTIVATING, AgentStatus.DEACTIVATED, AgentStatus.DELETED];
//-- on the team, but not set up on a computer yet
const UNEQUIPPED = [AgentStatus.NO_COMPUTER, AgentStatus.EQUIPPING];

const equipped = (agent: Member | undefined) => !!agent && !!agent.computerId && !UNEQUIPPED.includes(agent.status) && !GONE.includes(agent.status);

//-- Focus Mode unlocks when the company has a secretary, a PM leading an active project, those agents set up on their
//-- computers, and the company's AI providers and memory (design/focus-mode-plan.md §1).
export const focusReadiness = (agents: Member[], projects: Team[], setup: Pick<TenantSetup, "aiProviders" | "memory">): FocusReadiness => {
    const team = new Map(agents.filter((agent) => !GONE.includes(agent.status)).map((agent) => [agent.id, agent]));
    const secretaries = [...team.values()].filter((agent) => agent.role === Role.SECRETARY);
    const led = projects.filter((project) => project.status === ProjectStatus.ACTIVE && project.pmId && team.get(project.pmId)?.role === Role.PROJECT_MANAGER);

    const secretary = secretaries.length > 0;
    const projectManager = [...team.values()].some((agent) => agent.role === Role.PROJECT_MANAGER);
    const project = led.length > 0;
    const ready = secretaries.some(equipped) && led.some((item) => [item.pmId, ...(item.engineerIds || [])].every((id) => !!id && equipped(team.get(id))));
    const focus = { secretary, projectManager, project, equipped: ready, aiProviders: setup.aiProviders, memory: setup.memory };
    return { ...focus, ready: Object.values(focus).every(Boolean) };
};
