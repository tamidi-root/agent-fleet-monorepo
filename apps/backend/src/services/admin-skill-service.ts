import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    type AdminSkillCatalog,
    type AdminSkillDetail,
    type AdminSkillVersionDetail,
    Role,
    RoleDefault,
    Skill,
    SkillVersion,
    SkillVersionStatus,
} from "common";

import { Errors } from "../utils/errors";

//-- One agent's use of skills: the pinned versions and the auto-update setting. Only counts leave this service.
interface SkillUse {
    tenantId: string;
    autoUpdate: boolean;
    versions: Map<string, number>;
}

const ROLES = Object.values(Role);

@Register()
export class AdminSkillService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    //-- agents (not deleted) with their pinned skills, read as `skillId@version` only
    private async skillUses(): Promise<SkillUse[]> {
        const agents = await this.db
            .use(Agent)
            .getRecords({ _neq: { status: AgentStatus.DELETED } }, { projection: ["tenantId", "skills", "autoUpdateSkills"] });

        return agents.map((agent) => ({
            tenantId: String(agent.tenantId),
            //-- auto-update skills is on by default
            autoUpdate: agent.autoUpdateSkills !== false,
            versions: new Map(
                (agent.skills || [])
                    .map((ref) => {
                        const at = ref.lastIndexOf("@");
                        return [ref.slice(0, at), Number(ref.slice(at + 1))] as const;
                    })
                    .filter(([id, version]) => !!id && Number.isInteger(version)),
            ),
        }));
    }

    //-- agents (any tenant, not deleted) with any version of the skill
    async countAgentsUsing(skillId: string) {
        return (await this.skillUses()).filter((use) => use.versions.has(skillId)).length;
    }

    async requireSkill(skillId: string, tx?: ITransaction) {
        const skill = await this.db.use(Skill, tx).getOne({ _eq: { skillId } });
        if (!skill || skill.removed) {
            throw Errors.NOT_FOUND("Skill not found");
        }
        return skill;
    }

    async requireVersion(skillId: string, version: number, tx?: ITransaction) {
        const record = Number.isInteger(version) ? await this.db.use(SkillVersion, tx).getOne({ _eq: { skillId, version } }) : undefined;
        if (!record) {
            throw Errors.NOT_FOUND("Version not found");
        }
        return record;
    }

    async getRoleDefaults(tx?: ITransaction) {
        const records = await this.db.use(RoleDefault, tx).getRecords({});
        return ROLES.map((role) => {
            const record = records.find((entry) => entry.role === role);
            const requiredSkillIds = record?.requiredSkillIds || [];
            const skillIds = (record?.skillIds || []).filter((skillId) => !requiredSkillIds.includes(skillId));
            const availableSkillIds = (record?.availableSkillIds || []).filter((skillId) => !requiredSkillIds.includes(skillId) && !skillIds.includes(skillId));
            return { role, skillIds, requiredSkillIds, availableSkillIds };
        });
    }

    //-- `tx`: right after saving role defaults, read them back inside the same transaction (not committed yet)
    async getCatalog(tx?: ITransaction): Promise<AdminSkillCatalog> {
        const [skills, drafts, uses, roleDefaults] = await Promise.all([
            this.db.use(Skill).getRecords({ _neq: { removed: true } }, { order: [{ createdAt: "asc" }] }),
            this.db.use(SkillVersion).getRecords({ _eq: { status: SkillVersionStatus.DRAFT } }, { projection: ["skillId", "version"] }),
            this.skillUses(),
            this.getRoleDefaults(tx),
        ]);

        return {
            skills: skills.map((skill) => {
                const using = uses.filter((use) => use.versions.has(skill.skillId));
                return {
                    skillId: skill.skillId,
                    displayName: skill.displayName,
                    needs: skill.needs || [],
                    currentVersion: skill.currentVersion ?? undefined,
                    draftVersion: drafts.find((draft) => draft.skillId === skill.skillId)?.version,
                    agents: using.length,
                    agentsOnOlder: skill.currentVersion
                        ? using.filter((use) => use.versions.get(skill.skillId)! < skill.currentVersion!).length
                        : 0,
                };
            }),
            roleDefaults,
        };
    }

    async getDetail(skillId: string): Promise<AdminSkillDetail> {
        const skill = await this.requireSkill(skillId);
        const [versions, uses, roleDefaults] = await Promise.all([
            this.db.use(SkillVersion).getRecords({ _eq: { skillId } }, { projection: ["version", "status", "publishedAt", "changeNote"], order: [{ version: "desc" }] }),
            this.skillUses(),
            this.getRoleDefaults(),
        ]);
        const using = uses.filter((use) => use.versions.has(skillId));
        const current = skill.currentVersion;

        return {
            skillId: skill.skillId,
            displayName: skill.displayName,
            description: skill.description ?? undefined,
            needs: skill.needs || [],
            currentVersion: current ?? undefined,
            defaultFor: roleDefaults.filter((entry) => entry.skillIds.includes(skillId)).map((entry) => entry.role),
            requiredFor: roleDefaults.filter((entry) => entry.requiredSkillIds.includes(skillId)).map((entry) => entry.role),
            availableFor: roleDefaults.filter((entry) => entry.availableSkillIds.includes(skillId)).map((entry) => entry.role),
            agents: using.length,
            olderAutoUpdateOff: current
                ? using.filter((use) => use.versions.get(skillId)! < current && !use.autoUpdate).length
                : 0,
            versions: versions.map((version) => {
                const on = using.filter((use) => use.versions.get(skillId) === version.version);
                return {
                    version: version.version,
                    status: version.status,
                    publishedAt: version.publishedAt ?? undefined,
                    changeNote: version.changeNote ?? undefined,
                    agents: on.length,
                    tenants: new Set(on.map((use) => use.tenantId)).size,
                };
            }),
        };
    }

    async getVersionDetail(skillId: string, version: number): Promise<AdminSkillVersionDetail> {
        const skill = await this.requireSkill(skillId);
        const record = await this.requireVersion(skillId, version);
        const base = record.basedOnVersion
            ? await this.db.use(SkillVersion).getOne({ _eq: { skillId, version: record.basedOnVersion } }, { projection: ["instructions"] })
            : undefined;
        const using = (await this.skillUses()).filter((use) => use.versions.has(skillId));

        return {
            skillId,
            version: record.version,
            status: record.status,
            instructions: record.instructions ?? undefined,
            changeNote: record.changeNote ?? undefined,
            basedOnVersion: record.basedOnVersion ?? undefined,
            baseInstructions: base?.instructions ?? undefined,
            publishedAt: record.publishedAt ?? undefined,
            currentVersion: skill.currentVersion ?? undefined,
            autoUpdateOn: using.filter((use) => use.autoUpdate).length,
            autoUpdateOff: using.filter((use) => !use.autoUpdate).length,
        };
    }
}
