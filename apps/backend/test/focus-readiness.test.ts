import { describe, expect, it } from "vitest";

import { AgentStatus, ProjectStatus, Role } from "common";

import { focusReadiness } from "../src/services/focus-readiness";

const agent = (id: string, role: Role, status = AgentStatus.AVAILABLE, computerId: string | undefined = "c1") => ({ id, role, status, computerId });
const setup = { aiProviders: true, memory: true };
const lisa = agent("lisa", Role.SECRETARY);
const nathan = agent("nathan", Role.PROJECT_MANAGER);
const minh = agent("minh", Role.ENGINEER);
const shop = { status: ProjectStatus.ACTIVE, pmId: "nathan", engineerIds: ["minh"] };

describe("focusReadiness", () => {
    it("unlocks with an equipped secretary, PM and project team, and the company set up", () => {
        expect(focusReadiness([lisa, nathan, minh], [shop], setup)).toEqual({
            secretary: true,
            projectManager: true,
            project: true,
            equipped: true,
            aiProviders: true,
            memory: true,
            ready: true,
        });
    });

    it("stays locked without a secretary", () => {
        const focus = focusReadiness([nathan, minh], [shop], setup);
        expect(focus.secretary).toBe(false);
        expect(focus.equipped).toBe(false);
        expect(focus.ready).toBe(false);
    });

    it("needs an active project led by the PM", () => {
        expect(focusReadiness([lisa, nathan], [{ ...shop, status: ProjectStatus.PAUSED }], setup).project).toBe(false);
        expect(focusReadiness([lisa, nathan], [{ ...shop, pmId: undefined }], setup).project).toBe(false);
        expect(focusReadiness([lisa, nathan], [], setup)).toMatchObject({ projectManager: true, project: false, ready: false });
    });

    it("counts a retired PM as gone", () => {
        const focus = focusReadiness([lisa, { ...nathan, status: AgentStatus.DEACTIVATED }, minh], [shop], setup);
        expect(focus).toMatchObject({ projectManager: false, project: false, ready: false });
    });

    it("needs every agent of the project to have a computer and be set up on it", () => {
        expect(focusReadiness([lisa, nathan, { ...minh, status: AgentStatus.EQUIPPING }], [shop], setup).equipped).toBe(false);
        expect(focusReadiness([lisa, nathan, { ...minh, computerId: undefined }], [shop], setup).equipped).toBe(false);
        expect(focusReadiness([{ ...lisa, status: AgentStatus.NO_COMPUTER }, nathan, minh], [shop], setup).equipped).toBe(false);
        //-- asleep or offline still counts: the agent is set up
        expect(focusReadiness([lisa, { ...nathan, status: AgentStatus.SLEEPING }, { ...minh, status: AgentStatus.OFFLINE }], [shop], setup).equipped).toBe(true);
    });

    it("is enough that one project's team is equipped", () => {
        const other = { status: ProjectStatus.ACTIVE, pmId: "nathan", engineerIds: ["ghost"] };
        expect(focusReadiness([lisa, nathan, minh], [other, shop], setup).ready).toBe(true);
    });

    it("needs the company's AI providers and memory", () => {
        expect(focusReadiness([lisa, nathan, minh], [shop], { aiProviders: false, memory: true })).toMatchObject({ aiProviders: false, ready: false });
        expect(focusReadiness([lisa, nathan, minh], [shop], { aiProviders: true, memory: false })).toMatchObject({ memory: false, ready: false });
    });
});
