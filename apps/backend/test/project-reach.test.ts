import { describe, expect, it } from "vitest";

import { Role } from "common";

import { reachProblem, taskReachProblem } from "../src/services/project-reach";

//-- design/multi-project-plan.md §7: one engineer on two projects
const lisa = { id: "lisa", name: "Lisa", role: Role.SECRETARY };
const steve = { id: "steve", name: "Steve", role: Role.PROJECT_MANAGER };
const minh = { id: "minh", name: "Minh", role: Role.ENGINEER };
const lan = { id: "lan", name: "Lan", role: Role.ENGINEER };
const projects = [
    { id: "a", name: "Shopfront", pmId: "steve", engineerIds: ["minh", "lan"] },
    { id: "b", name: "Billing", pmId: "steve", engineerIds: ["minh"] },
];

describe("what an agent sends about a project", () => {
    it("goes to agents on that project, the secretary included", () => {
        expect(reachProblem(minh, [lan], projects, "a")).toBeUndefined();
        expect(reachProblem(minh, [lisa], projects, "b")).toBeUndefined();
    });

    it("never to an agent who isn't on it", () => {
        expect(reachProblem(minh, [lan], projects, "b")).toEqual({ kind: "outside", message: "Lan is not on Billing" });
        expect(reachProblem(lan, [steve], projects, "b")?.kind).toBe("outside");
    });

    it("without a project: to the secretary, or to someone the sender shares no project with", () => {
        expect(reachProblem(minh, [lisa], projects)).toBeUndefined();
        expect(reachProblem(minh, [lan], projects)?.kind).toBe("unnamed");
        expect(reachProblem(lisa, [minh], projects)).toBeUndefined();
    });

    it("an unknown project is refused", () => {
        expect(reachProblem(minh, [lan], projects, "c")?.kind).toBe("missing");
    });
});

describe("a task on no project", () => {
    it("stays between the secretary and the PMs", () => {
        expect(taskReachProblem(lisa, steve)).toBeUndefined();
        expect(taskReachProblem(steve, minh)?.kind).toBe("unnamed");
        expect(taskReachProblem(minh, steve)?.kind).toBe("unnamed");
    });
});
