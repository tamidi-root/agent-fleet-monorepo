//-- Roles are a fixed enum in code (design notes §2). Platform admins set the required and default skills per role.
export enum Role {
    SECRETARY = "SECRETARY", //-- previously "product manager"; one per tenant
    PROJECT_MANAGER = "PROJECT_MANAGER",
    ENGINEER = "ENGINEER",
}

export const SECRETARIES_PER_TENANT = 1;
