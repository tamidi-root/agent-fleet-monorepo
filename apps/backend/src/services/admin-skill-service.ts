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
import { parseSkillRef } from "./agent-service";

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
    private async skillUses(tx?: ITransaction): Promise<SkillUse[]> {
        const agents = await this.db
            .use(Agent, tx)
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

    //-- Required skills come with the role, so agents hired before a skill became required get it too: every
    //-- agent of the role (any tenant, not deleted) that lacks one gets it pinned at its current version. Skills
    //-- the agent already has keep their version. Only skill refs are read and written; returns how many changed.
    async backfillRequiredSkills(role: Role, requiredSkillIds: string[], currentVersions: Map<string, number>, tx?: ITransaction) {
        if (!requiredSkillIds.length) {
            return 0;
        }

        const agents = await this.db
            .use(Agent, tx)
            .getRecords({ _and: [{ _eq: { role } }, { _neq: { status: AgentStatus.DELETED } }] }, { projection: ["id", "skills"] });

        let changed = 0;
        for (const agent of agents) {
            const skills = agent.skills || [];
            const has = new Set(skills.map((ref) => parseSkillRef(ref).skillId));
            const missing = requiredSkillIds.filter((skillId) => !has.has(skillId));

            if (missing.length) {
                const added = missing.map((skillId) => `${skillId}@${currentVersions.get(skillId) || 1}`);
                await this.db.use(Agent, tx).updateById(agent.id, { skills: [...skills, ...added] });
                changed++;
            }
        }
        return changed;
    }

    //-- A required skill's version is the platform's to keep: publishing a new one is a hotfix. Every agent with the
    //-- skill (any tenant, any role, not deleted) moves to the new version, whatever its auto-update setting. Skills
    //-- no role requires are left to the agents (design notes §5). Returns how many agents moved.
    async hotfixRequiredSkill(skillId: string, version: number, tx?: ITransaction) {
        const roles = await this.db.use(RoleDefault, tx).getRecords({}, { projection: ["requiredSkillIds"] });
        if (!roles.some((entry) => entry.requiredSkillIds?.includes(skillId))) {
            return 0;
        }

        const agents = await this.db
            .use(Agent, tx)
            .getRecords({ _neq: { status: AgentStatus.DELETED } }, { projection: ["id", "skills"] });

        let moved = 0;
        for (const agent of agents) {
            const skills = agent.skills || [];
            const older = skills.some((ref) => {
                const pinned = parseSkillRef(ref);
                return pinned.skillId === skillId && pinned.version < version;
            });

            if (older) {
                const updated = skills.map((ref) => (parseSkillRef(ref).skillId === skillId ? `${skillId}@${version}` : ref));
                await this.db.use(Agent, tx).updateById(agent.id, { skills: updated });
                moved++;
            }
        }
        return moved;
    }

    //-- A new version of a skill no role requires: agents with auto-update on (the default) move to it; those with it
    //-- off stay where they are until the owner updates them. `tenantId`: a company skill, its agents only.
    async rolloutVersion(skillId: string, version: number, tenantId?: string, tx?: ITransaction) {
        const agents = await this.db
            .use(Agent, tx)
            .getRecords({ _and: [{ _neq: { status: AgentStatus.DELETED } }, { _neq: { autoUpdateSkills: false } }, ...(tenantId ? [{ _eq: { tenantId } }] : [])] }, { projection: ["id", "skills"] });
        let moved = 0;
        for (const agent of agents) {
            const skills = agent.skills || [];
            if (!skills.some((ref) => parseSkillRef(ref).skillId === skillId && parseSkillRef(ref).version < version)) continue;
            await this.db.use(Agent, tx).updateById(agent.id, { skills: skills.map((ref) => (parseSkillRef(ref).skillId === skillId ? `${skillId}@${version}` : ref)) });
            moved++;
        }
        return moved;
    }

    async requireSkill(skillId: string, tx?: ITransaction) {
        const skill = await this.db.use(Skill, tx).getOne({ _eq: { skillId } });
        //-- a company's own skill isn't the platform's to see or change
        if (!skill || skill.removed || skill.tenantId) {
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

    //-- `tx`: right after saving role defaults (and backfilling required skills), read them back inside the same
    //-- transaction (not committed yet). Reads on the transaction run one at a time: a session takes one at once.
    async getCatalog(tx?: ITransaction): Promise<AdminSkillCatalog> {
        const [skills, drafts, [uses, roleDefaults]] = await Promise.all([
            this.db.use(Skill).getRecords({ _and: [{ _neq: { removed: true } }, { _eq: { tenantId: undefined } }] }, { order: [{ createdAt: "asc" }] }),
            this.db.use(SkillVersion).getRecords({ _eq: { status: SkillVersionStatus.DRAFT } }, { projection: ["skillId", "version"] }),
            this.skillUses(tx).then(async (uses) => [uses, await this.getRoleDefaults(tx)] as const),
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
        const [uses, roleDefaults] = await Promise.all([this.skillUses(), this.getRoleDefaults()]);
        const using = uses.filter((use) => use.versions.has(skillId));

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
            requiredFor: roleDefaults.filter((entry) => entry.requiredSkillIds.includes(skillId)).map((entry) => entry.role),
            autoUpdateOn: using.filter((use) => use.autoUpdate).length,
            autoUpdateOff: using.filter((use) => !use.autoUpdate).length,
        };
    }
}
