import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    type AgentDetail,
    type AgentSkill,
    AgentStatus,
    type CatalogSkill,
    Computer,
    Project,
    REQUIRED_SKILLS,
    Role,
    RoleDefault,
    SECRETARIES_PER_TENANT,
    Skill,
    type Tenant,
} from "common";

import { Errors } from "../utils/errors";
import { SystemSettingService } from "./system-setting-service";

const DEFAULT_MAX_AGENTS = 25;

//-- the orm clears a field when it is written as null
export type AgentUpdate = { [K in keyof Agent]?: Agent[K] | null };

//-- "backend@3" → { skillId: "backend", version: 3 }
export const parseSkillRef = (ref: string) => {
    const at = ref.lastIndexOf("@");
    return at < 0 ? { skillId: ref, version: 1 } : { skillId: ref.slice(0, at), version: Number(ref.slice(at + 1)) || 1 };
};

@Register()
export class AgentService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly systemSettingService: SystemSettingService,
    ) {
        super(db);
    }

    //-- skills in the platform catalog, by id
    async getCatalogSkills(): Promise<CatalogSkill[]> {
        const skills = await this.db.use(Skill).getRecords({ _neq: { removed: true } }, { order: [{ skillId: "asc" }] });
        return skills.map((skill) => ({
            skillId: skill.skillId,
            displayName: skill.displayName,
            description: skill.description,
            currentVersion: skill.currentVersion || 1,
            needs: skill.needs || [],
        }));
    }

    async getRoleDefaults() {
        const records = await this.db.use(RoleDefault).getRecords({});
        return (role: Role) => records.find((record) => record.role === role)?.skillIds || [];
    }

    async getMaxAgents(tenant: Tenant) {
        if (tenant.maxAgents) {
            return tenant.maxAgents;
        }
        return (await this.systemSettingService.getSettings())?.MAX_AGENTS_PER_TENANT || DEFAULT_MAX_AGENTS;
    }

    async countTeam(tenantId: string, tx?: ITransaction) {
        return await this.db.use(Agent, tx).count({ _and: [{ _eq: { tenantId } }, { _neq: { status: AgentStatus.RETIRED } }] });
    }

    //-- the company already has as many secretaries as it may (one)
    async hasSecretary(tenantId: string, tx?: ITransaction) {
        const secretaries = await this.db
            .use(Agent, tx)
            .count({ _and: [{ _eq: { tenantId, role: Role.SECRETARY } }, { _neq: { status: AgentStatus.RETIRED } }] });
        return secretaries >= SECRETARIES_PER_TENANT;
    }

    //-- required skills of the role plus the chosen ones, pinned at the catalog version. Skills already
    //-- pinned keep their version; unknown ids are dropped.
    async pinSkills(role: Role, additional: string[], current: string[] = []) {
        const catalog = await this.getCatalogSkills();
        const pinned = new Map(current.map((ref) => [parseSkillRef(ref).skillId, ref]));
        const ids = [...new Set([...REQUIRED_SKILLS[role], ...additional])];

        return ids
            .filter((skillId) => REQUIRED_SKILLS[role].includes(skillId) || catalog.some((skill) => skill.skillId === skillId))
            .map((skillId) => {
                const version = catalog.find((skill) => skill.skillId === skillId)?.currentVersion || 1;
                return pinned.get(skillId) || `${skillId}@${version}`;
            });
    }

    async requireAgent(tenantId: string, id: string, tx?: ITransaction) {
        const agent = await this.db.use(Agent, tx).getById(id);

        if (!agent || agent.tenantId !== tenantId) {
            throw Errors.NOT_FOUND("Agent not found");
        }

        return agent;
    }

    //-- the project an agent works on: its own projectId, else the project that lists it
    async projectNames(tenantId: string) {
        const projects = await this.db.use(Project).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "pmId", "engineerIds"] });

        return (agent: Pick<Agent, "id" | "projectId">) =>
            (
                projects.find((project) => project.id === agent.projectId) ||
                projects.find((project) => project.pmId === agent.id || project.engineerIds?.includes(agent.id))
            )?.name;
    }

    async getDetail(agent: Agent): Promise<AgentDetail> {
        const [catalog, projectName, computer] = await Promise.all([
            this.getCatalogSkills(),
            this.projectNames(agent.tenantId).then((nameOf) => nameOf(agent)),
            agent.computerId ? this.db.use(Computer).getById(agent.computerId) : Promise.resolve(undefined),
        ]);

        const skills: AgentSkill[] = (agent.skills || []).map((ref) => {
            const { skillId, version } = parseSkillRef(ref);
            return {
                skillId,
                version,
                currentVersion: catalog.find((skill) => skill.skillId === skillId)?.currentVersion,
                required: REQUIRED_SKILLS[agent.role].includes(skillId),
            };
        });

        return {
            id: agent.id,
            name: agent.name,
            personality: agent.personality,
            role: agent.role,
            status: agent.status,
            email: agent.email,
            hasEmailPassword: !!agent.hasEmailPassword,
            skills,
            autoUpdateSkills: !!agent.autoUpdateSkills,
            modelAlias: agent.modelAlias || "",
            budgetCents: agent.budgetCents || 0,
            spendCents: agent.spendCents || 0,
            activity: agent.activity,
            projectName,
            inboxCount: agent.inboxCount || 0,
            lastActiveAt: agent.lastActiveAt,
            computer: computer ? { id: computer.id, name: computer.name, kind: computer.kind, status: computer.status } : undefined,
            computerSize: agent.computerSize,
            computerSince: agent.computerSince,
            createdAt: agent.createdAt,
        };
    }
}
