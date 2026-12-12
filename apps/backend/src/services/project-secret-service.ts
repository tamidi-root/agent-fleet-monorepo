import { createHash } from "node:crypto";

import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    type Envelope,
    Project,
    PROJECT_SECRET_NAME,
    PROJECT_SECRET_NOTE_MAX,
    PROJECT_SECRET_ROLES,
    ProjectSecret,
    type ProjectSecretInfo,
    Role,
    type RuntimeProjectSecret,
    type RuntimeProjectSecretsResponse,
} from "common";

import { Errors } from "../utils/errors";
import { clearable } from "./project-service";

type Reader = Pick<Agent, "id" | "role"> & { status?: AgentStatus };

//-- Who reads a project's secret (design/project-secrets-plan.md): the project's PM if PROJECT_MANAGER is ticked, its
//-- engineers if ENGINEER is, and the secretary always. By the place on the project, whoever fills it now.
export const readsSecret = (project: Pick<Project, "pmId" | "engineerIds">, secret: Pick<ProjectSecret, "roles">, agent: Reader) =>
    agent.status !== AgentStatus.DELETED &&
    (agent.role === Role.SECRETARY ||
        (project.pmId === agent.id && secret.roles.includes(Role.PROJECT_MANAGER)) ||
        (!!project.engineerIds?.includes(agent.id) && secret.roles.includes(Role.ENGINEER)));

//-- what a change may say: the roles ticked (at least one), a short note
const checked = (roles: Role[], note?: string) => {
    const picked = PROJECT_SECRET_ROLES.filter((role) => (roles || []).includes(role));
    if (!picked.length) throw Errors.BAD_USER_INPUT("Tick who reads it: PM, Engineer or both");
    if ((roles || []).some((role) => !PROJECT_SECRET_ROLES.includes(role))) throw Errors.BAD_USER_INPUT("Only PM and Engineer can be ticked");
    const text = (note || "").trim();
    if (text.length > PROJECT_SECRET_NOTE_MAX) throw Errors.BAD_USER_INPUT(`A note is at most ${PROJECT_SECRET_NOTE_MAX} characters`);
    return { roles: picked, note: text };
};

const sealed = (value?: Envelope) => !!value && Array.isArray(value.wraps) && typeof value.body === "string";

@Register()
export class ProjectSecretService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    async list(tenantId: string, projectId: string, tx?: ITransaction): Promise<ProjectSecretInfo[]> {
        const secrets = await this.db.use(ProjectSecret, tx).getRecords({ _eq: { tenantId, projectId } });
        const names = await this.agentNames(tenantId, secrets, tx);
        return secrets.sort((a, b) => a.name.localeCompare(b.name)).map((secret) => this.info(secret, names));
    }

    //-- added, or (by name) replaced: the tenant owner (`by` their user id) or the secretary (its agent id). The value is
    //-- sealed before it gets here; the platform never sees it.
    async set(
        tenantId: string,
        projectId: string,
        body: { name: string; note?: string; roles: Role[]; value?: Envelope },
        by: string,
        options: { secretId?: string; upsert?: boolean },
        tx?: ITransaction,
    ) {
        await this.requireProject(tenantId, projectId, tx);
        const { roles, note } = checked(body.roles, body.note);
        if (body.value !== undefined && !sealed(body.value)) throw Errors.BAD_USER_INPUT("The value comes sealed");
        const existing = options.secretId
            ? await this.require(tenantId, projectId, options.secretId, tx)
            : await this.db.use(ProjectSecret, tx).getOne({ _eq: { tenantId, projectId, name: body.name } });
        if (!existing) {
            if (!PROJECT_SECRET_NAME.test(body.name || "")) throw Errors.BAD_USER_INPUT("A name is A–Z, 0–9 and _, starting with a letter, at most 64");
            if (!body.value) throw Errors.BAD_USER_INPUT("A new secret needs its value");
            return await this.db.use(ProjectSecret, tx).createOne({ tenantId, projectId, name: body.name, ...(note && { note }), roles, value: body.value, updatedBy: by });
        }
        if (!options.secretId && !options.upsert) throw Errors.BAD_USER_INPUT(`${body.name} is already a secret of this project`);
        if (body.value) {
            //-- the orm merges nested objects key by key: clear the envelope first so it is replaced whole
            await this.db.use(ProjectSecret, tx).updateById(existing.id, clearable<ProjectSecret>({ value: null }));
        }
        await this.db.use(ProjectSecret, tx).updateById(existing.id, clearable<ProjectSecret>({ note: note || null, roles, ...(body.value && { value: body.value }), updatedBy: by }));
        return (await this.db.use(ProjectSecret, tx).getById(existing.id))!;
    }

    async remove(tenantId: string, projectId: string, secretId: string, tx?: ITransaction) {
        const secret = await this.require(tenantId, projectId, secretId, tx);
        await this.db.use(ProjectSecret, tx).deleteById(secret.id);
        return secret;
    }

    async removeByName(tenantId: string, projectId: string, name: string, tx?: ITransaction) {
        const secret = await this.db.use(ProjectSecret, tx).getOne({ _eq: { tenantId, projectId, name } });
        if (!secret) throw Errors.NOT_FOUND(`The project has no secret ${name}`);
        await this.db.use(ProjectSecret, tx).deleteById(secret.id);
        return secret;
    }

    //-- what an agent's runtime gets: the secrets it reads with their values; the secretary also every project's agents by
    //-- role (it seals what it sets for them)
    async forAgent(tenantId: string, agent: Reader): Promise<RuntimeProjectSecretsResponse> {
        const [projects, secrets] = await Promise.all([
            this.db.use(Project).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "pmId", "engineerIds"] }),
            this.db.use(ProjectSecret).getRecords({ _eq: { tenantId } }),
        ]);
        const names = await this.agentNames(tenantId, secrets);
        const mine = secrets.filter((secret) => {
            const project = projects.find((record) => record.id === secret.projectId);
            return project && readsSecret(project, secret, agent);
        });
        const out: RuntimeProjectSecret[] = mine
            .sort((a, b) => a.projectId.localeCompare(b.projectId) || a.name.localeCompare(b.name))
            .map((secret) => ({ ...this.info(secret, names), value: secret.value }));
        return {
            secrets: out,
            ...(agent.role === Role.SECRETARY && {
                projects: projects.map((project) => ({ id: project.id, name: project.name, ...(project.pmId && { pmId: project.pmId }), engineerIds: project.engineerIds || [] })),
            }),
        };
    }

    //-- changes whenever the runtime should fetch them again: a secret it reads set, replaced, removed, or widened to it
    async versionFor(tenantId: string, agent: Reader) {
        const { secrets } = await this.forAgent(tenantId, agent);
        if (!secrets.length) return undefined;
        const shape = secrets.map((secret) => [secret.id, secret.name, secret.note || "", secret.value?.nonce, secret.value?.wraps.length]);
        return createHash("sha256").update(JSON.stringify(shape)).digest("base64url").slice(0, 16);
    }

    private info(secret: ProjectSecret, names: Map<string, string>): ProjectSecretInfo {
        const agentName = secret.updatedBy ? names.get(secret.updatedBy) : undefined;
        return {
            id: secret.id,
            projectId: secret.projectId,
            name: secret.name,
            ...(secret.note && { note: secret.note }),
            roles: secret.roles || [],
            ...(agentName && { updatedByAgent: agentName }),
            updatedAt: secret.lastModified || secret.createdAt,
        };
    }

    //-- the agents among who set them (the rest is the tenant owner)
    private async agentNames(tenantId: string, secrets: ProjectSecret[], tx?: ITransaction) {
        const ids = [...new Set(secrets.map((secret) => secret.updatedBy).filter((id): id is string => !!id))];
        if (!ids.length) return new Map<string, string>();
        const agents = await this.db.use(Agent, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _in: { id: ids } }] }, { projection: ["id", "name"] });
        return new Map(agents.map((agent) => [agent.id, agent.name]));
    }

    private async requireProject(tenantId: string, projectId: string, tx?: ITransaction) {
        const project = await this.db.use(Project, tx).getById(projectId).catch(() => undefined);
        if (!project || project.tenantId !== tenantId) throw Errors.NOT_FOUND("No such project");
        return project;
    }

    private async require(tenantId: string, projectId: string, secretId: string, tx?: ITransaction) {
        const secret = await this.db.use(ProjectSecret, tx).getById(secretId).catch(() => undefined);
        if (!secret || secret.tenantId !== tenantId || secret.projectId !== projectId) throw Errors.NOT_FOUND("No such secret");
        return secret;
    }
}
