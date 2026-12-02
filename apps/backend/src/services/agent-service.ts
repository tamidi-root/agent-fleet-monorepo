import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Activity,
    Agent,
    type AgentDetail,
    type AgentSkill,
    AgentStatus,
    type CatalogSkill,
    Computer,
    Project,
    Role,
    RoleDefault,
    SECRETARIES_PER_TENANT,
    Skill,
    type Tenant,
} from "common";

import { Errors } from "../utils/errors";
import { SystemSettingService } from "./system-setting-service";
import { UploadService } from "./upload-service";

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
        private readonly uploadService: UploadService,
    ) {
        super(db);
    }

    //-- skills in the platform catalog, by id
    //-- the platform's skills, and (for a company) its own
    async getCatalogSkills(tenantId?: string): Promise<CatalogSkill[]> {
        const skills = await this.db
            .use(Skill)
            .getRecords({ _and: [{ _neq: { removed: true } }, { _or: [{ _eq: { tenantId: undefined } }, ...(tenantId ? [{ _eq: { tenantId } }] : [])] }] }, { order: [{ skillId: "asc" }] });
        return skills.map((skill) => ({
            skillId: skill.skillId,
            displayName: skill.displayName,
            description: skill.description,
            currentVersion: skill.currentVersion || 1,
            needs: skill.needs || [],
            ...(skill.tenantId && { company: true }),
        }));
    }

    //-- skills per role, as set by platform admins: required (locked), default (pre-selected), available (offered)
    async getRoleSkills() {
        const records = await this.db.use(RoleDefault).getRecords({});
        const of = (role: Role) => records.find((record) => record.role === role);
        const required = (role: Role) => of(role)?.requiredSkillIds || [];
        const defaults = (role: Role) => (of(role)?.skillIds || []).filter((skillId) => !required(role).includes(skillId));
        const available = (role: Role) =>
            (of(role)?.availableSkillIds || []).filter((skillId) => !required(role).includes(skillId) && !defaults(role).includes(skillId));
        return { required, defaults, available };
    }

    async getMaxAgents(tenant: Tenant) {
        if (tenant.maxAgents) {
            return tenant.maxAgents;
        }
        return (await this.systemSettingService.getSettings())?.MAX_AGENTS_PER_TENANT || DEFAULT_MAX_AGENTS;
    }

    async countTeam(tenantId: string, tx?: ITransaction) {
        return await this.db.use(Agent, tx).count({ _and: [{ _eq: { tenantId } }, { _neq: { status: AgentStatus.DELETED } }] });
    }

    //-- the company already has as many secretaries as it may (one)
    async hasSecretary(tenantId: string, tx?: ITransaction) {
        const secretaries = await this.db
            .use(Agent, tx)
            .count({ _and: [{ _eq: { tenantId, role: Role.SECRETARY } }, { _neq: { status: AgentStatus.DELETED } }] });
        return secretaries >= SECRETARIES_PER_TENANT;
    }

    //-- required skills of the role plus the chosen ones, pinned at the catalog version. Only the role's default
    //-- skills can be chosen, or ones the agent already has (kept even if the role no longer offers them).
    //-- Skills already pinned keep their version; anything else is dropped.
    async pinSkills(tenantId: string, role: Role, chosen: string[], current: string[] = []) {
        const [catalog, roleSkills] = await Promise.all([this.getCatalogSkills(tenantId), this.getRoleSkills()]);
        const pinned = new Map(current.map((ref) => [parseSkillRef(ref).skillId, ref]));
        //-- the company's own skills are offered to every role
        const company = catalog.filter((skill) => skill.company).map((skill) => skill.skillId);
        const offered = new Set([...roleSkills.defaults(role), ...roleSkills.available(role), ...company, ...pinned.keys()]);
        const ids = [...new Set([...roleSkills.required(role), ...chosen.filter((skillId) => offered.has(skillId))])];

        return ids
            .filter((skillId) => pinned.has(skillId) || catalog.some((skill) => skill.skillId === skillId))
            .map((skillId) => {
                const version = catalog.find((skill) => skill.skillId === skillId)?.currentVersion || 1;
                return pinned.get(skillId) || `${skillId}@${version}`;
            });
    }

    //-- a deleted agent is gone for the tenant
    async requireAgent(tenantId: string, id: string, tx?: ITransaction) {
        const agent = await this.db
            .use(Agent, tx)
            .getById(id)
            .catch(() => undefined);

        if (!agent || agent.tenantId !== tenantId || agent.status === AgentStatus.DELETED) {
            throw Errors.NOT_FOUND("Agent not found");
        }

        return agent;
    }

    //-- An agent has history once it worked or received messages: it can then only be deactivated, never
    //-- deleted. Being on a project or having a computer is not history.
    async hasHistory(agent: Pick<Agent, "id" | "tenantId" | "lastActiveAt" | "inboxCount">, tx?: ITransaction) {
        if (agent.lastActiveAt || (agent.inboxCount || 0) > 0) {
            return true;
        }
        return (await this.db.use(Activity, tx).count({ _eq: { tenantId: agent.tenantId, agentId: agent.id } })) > 0;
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
        const [catalog, roleSkills, projectName, computer, avatarUrl, history] = await Promise.all([
            this.getCatalogSkills(agent.tenantId),
            this.getRoleSkills(),
            this.projectNames(agent.tenantId).then((nameOf) => nameOf(agent)),
            agent.computerId ? this.db.use(Computer).getById(agent.computerId) : Promise.resolve(undefined),
            this.uploadService.publicUrl(agent.avatar),
            this.hasHistory(agent),
        ]);

        const skills: AgentSkill[] = (agent.skills || []).map((ref) => {
            const { skillId, version } = parseSkillRef(ref);
            return {
                skillId,
                version,
                currentVersion: catalog.find((skill) => skill.skillId === skillId)?.currentVersion,
                required: roleSkills.required(agent.role).includes(skillId),
            };
        });

        return {
            id: agent.id,
            name: agent.name,
            personality: agent.personality,
            avatarUrl,
            role: agent.role,
            status: agent.status,
            email: agent.email || "",
            hasEmailPassword: !!agent.hasEmailPassword,
            skills,
            autoUpdateSkills: !!agent.autoUpdateSkills,
            budgetCents: agent.budgetCents || 0,
            spendCents: agent.spendCents || 0,
            activity: agent.activity,
            projectName,
            inboxCount: agent.inboxCount || 0,
            lastActiveAt: agent.lastActiveAt,
            computer: computer ? { id: computer.id, name: computer.name || "", kind: computer.kind, status: computer.status } : undefined,
            computerSince: agent.computerSince,
            runtimeVersion: agent.runtimeVersion,
            runtimeSeenAt: agent.runtimeSeenAt,
            windDown: agent.windDown,
            windDownSince: agent.windDownSince,
            deletable: !history,
            createdAt: agent.createdAt,
        };
    }
}
