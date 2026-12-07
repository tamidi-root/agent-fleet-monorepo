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
    type CatalogPack,
    SkillPack,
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

//-- A role's skills as kept, made consistent: required without repeats; suggested packs that still exist.
export const roleSkillsOf = (record: Pick<RoleDefault, "requiredSkillIds" | "suggestedPackIds"> | undefined, packIds: string[]) => ({
    required: [...new Set(record?.requiredSkillIds || [])],
    suggestedPackIds: [...new Set(record?.suggestedPackIds || [])].filter((id) => packIds.includes(id)),
});

export const packOf = (pack: SkillPack): CatalogPack => ({
    id: pack.id,
    name: pack.name,
    ...(pack.description && { description: pack.description }),
    skillIds: [...new Set(pack.skillIds || [])],
});

@Register()
export class AgentService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly systemSettingService: SystemSettingService,
        private readonly uploadService: UploadService,
    ) {
        super(db);
    }

    //-- the platform's published skills, and (for a company) its own
    async getCatalogSkills(tenantId?: string): Promise<CatalogSkill[]> {
        const records = await this.db
            .use(Skill)
            .getRecords({ _and: [{ _neq: { removed: true } }, { _or: [{ _eq: { tenantId: undefined } }, ...(tenantId ? [{ _eq: { tenantId } }] : [])] }] }, { order: [{ skillId: "asc" }] });
        const skills = records.filter((skill) => skill.tenantId || skill.currentVersion);
        return skills.map((skill) => ({
            skillId: skill.skillId,
            displayName: skill.displayName,
            description: skill.description,
            currentVersion: skill.currentVersion || 1,
            ...(skill.tenantId && { company: true }),
        }));
    }

    //-- every skill pack, oldest first
    async getPacks(tx?: ITransaction): Promise<CatalogPack[]> {
        const records = await this.db.use(SkillPack, tx).getRecords({}, { order: [{ createdAt: "asc" }] });
        return records.map(packOf);
    }

    //-- skills per role, as set by platform admins: required (locked) and the packs ticked by default on hire
    async getRoleSkills() {
        const [records, packs] = await Promise.all([this.db.use(RoleDefault).getRecords({}), this.getPacks()]);
        const of = (role: Role) => roleSkillsOf(records.find((record) => record.role === role), packs.map((pack) => pack.id));
        return { required: (role: Role) => of(role).required, suggestedPackIds: (role: Role) => of(role).suggestedPackIds, packs };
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

    //-- required skills of the role plus the chosen ones, pinned at the catalog version. Any published platform skill
    //-- or the company's own can be chosen, or one the agent already has (kept even if no longer in the catalog).
    //-- Skills already pinned keep their version; anything else is dropped.
    async pinSkills(tenantId: string, role: Role, chosen: string[], current: string[] = []) {
        const [catalog, roleSkills] = await Promise.all([this.getCatalogSkills(tenantId), this.getRoleSkills()]);
        const pinned = new Map(current.map((ref) => [parseSkillRef(ref).skillId, ref]));
        const offered = new Set([...catalog.map((skill) => skill.skillId), ...pinned.keys()]);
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

    //-- the projects an agent is on (the projects' own lists say who is on them), by name: "a, b"
    async projectNames(tenantId: string) {
        const projects = await this.db.use(Project).getRecords({ _eq: { tenantId } }, { projection: ["id", "name", "pmId", "engineerIds"] });

        return (agent: Pick<Agent, "id">) =>
            projects
                .filter((project) => project.pmId === agent.id || project.engineerIds?.includes(agent.id))
                .map((project) => project.name)
                .join(", ") || undefined;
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
