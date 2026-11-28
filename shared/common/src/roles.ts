//-- Roles are a fixed enum in code (design notes §2). Platform admins only set default skills per role.
export enum Role {
    SECRETARY = "SECRETARY", //-- previously "product manager"; one per tenant
    PROJECT_MANAGER = "PROJECT_MANAGER",
    ENGINEER = "ENGINEER",
}

export const SECRETARIES_PER_TENANT = 1;

//-- Required skills come with the role and cannot be removed from an agent.
export const REQUIRED_SKILLS: Record<Role, readonly string[]> = {
    [Role.SECRETARY]: ["team-chat", "email", "planning"],
    [Role.PROJECT_MANAGER]: ["team-chat", "email", "review", "playwright-e2e"],
    [Role.ENGINEER]: ["team-chat", "email", "review"],
};
