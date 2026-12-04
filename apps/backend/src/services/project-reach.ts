import { type Agent, type Project, Role } from "common";

import { isMember } from "./project-service";

type Who = Pick<Agent, "id" | "name" | "role">;
type Team = Pick<Project, "id" | "name" | "pmId" | "engineerIds">;

export interface ReachProblem {
    kind: "missing" | "outside" | "unnamed";
    message: string;
}

//-- What an agent knows of a project goes only to agents on it (design/multi-project-plan.md §3); the secretary counts as
//-- on every project. With a project: the sender and every recipient are on it. Without one: a recipient is the
//-- secretary, or an agent the sender shares no project with (nothing of a project can be in it); the secretary may
//-- write to anyone without one (company matters).
export const reachProblem = (sender: Who, recipients: Who[], projects: Team[], projectId?: string): ReachProblem | undefined => {
    const on = (project: Team, agent: Who) => agent.role === Role.SECRETARY || isMember(project, agent.id);
    if (projectId) {
        const project = projects.find((item) => item.id === projectId);
        if (!project) return { kind: "missing", message: "Project not found" };
        const outside = [sender, ...recipients].find((agent) => !on(project, agent));
        return outside ? { kind: "outside", message: `${outside.name} is not on ${project.name}` } : undefined;
    }
    if (sender.role === Role.SECRETARY) return undefined;
    const shared = recipients.find((agent) => agent.role !== Role.SECRETARY && projects.some((project) => isMember(project, sender.id) && isMember(project, agent.id)));
    return shared ? { kind: "unnamed", message: `Name the project: you and ${shared.name} work together on a project` } : undefined;
};

//-- A task on no project goes only up or down the chain outside projects (the secretary and the PMs), never to or from
//-- an engineer.
export const taskReachProblem = (giver: Who, holder: Who): ReachProblem | undefined =>
    holder.role === Role.ENGINEER || giver.role === Role.ENGINEER ? { kind: "unnamed", message: "Work with an engineer is always on a project: name it" } : undefined;
