import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentStatus,
    COMPANY_SKILL_CHANGE_NOTE_MAX,
    COMPANY_SKILL_ID,
    COMPANY_SKILL_DESCRIPTION_MAX,
    COMPANY_SKILL_NAME_MAX,
    type CompanySkillInfo,
    type CompanySkillListResponse,
    RealtimeEventType,
    type SaveCompanySkillBody,
    Skill,
    SkillVersion,
    SkillVersionStatus,
    User,
} from "common";

import { Errors } from "../utils/errors";
import { AdminSkillService } from "./admin-skill-service";
import { parseSkillRef } from "./agent-service";
import { clearable } from "./project-service";
import { RealtimeEventService } from "./realtime/realtime-event-service";

const text = (value: string | undefined, max: number) => value?.trim().slice(0, max) || undefined;

//-- A company's own skills (design/agent-runtime-plan.md §5.4): only that company sees and assigns them (as optional
//-- skills of any role); the platform admin never does. Each version's SKILL.md is sealed in the owner's browser; key
//-- sync gives it to the agents that have that version. A new version moves agents with auto-update on.
@Register()
export class CompanySkillService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly adminSkills: AdminSkillService,
        private readonly realtime: RealtimeEventService,
    ) {
        super(db);
    }

    async list(tenantId: string, tx?: ITransaction): Promise<CompanySkillListResponse> {
        const skills = await this.db.use(Skill, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _neq: { removed: true } }] }, { order: [{ displayName: "asc" }] });
        if (!skills.length) return { skills: [] };
        const [versions, agents, users] = await Promise.all([
            this.db.use(SkillVersion, tx).getRecords({ _in: { skillId: skills.map((skill) => skill.skillId) } }),
            this.db.use(Agent, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _neq: { status: AgentStatus.DELETED } }] }, { projection: ["skills"] }),
            this.db.use(User, tx).getByIds([...new Set(skills.map((skill) => skill.updatedBy).filter((id): id is string => !!id))], { projection: ["id", "displayName", "email"] }).catch(() => []),
        ]);
        const pinsOf = (skillId: string) => agents.flatMap((agent) => (agent.skills || []).map(parseSkillRef).filter((pin) => pin.skillId === skillId));
        return {
            skills: skills.flatMap((skill): CompanySkillInfo[] => {
                const current = versions.find((version) => version.skillId === skill.skillId && version.version === skill.currentVersion);
                if (!current?.content || !skill.currentVersion) return [];
                const pins = pinsOf(skill.skillId);
                const user = users.find((record) => record.id === skill.updatedBy);
                return [{
                    skillId: skill.skillId,
                    displayName: skill.displayName,
                    currentVersion: skill.currentVersion,
                    content: current.content,
                    agents: pins.length,
                    agentsOnOlder: pins.filter((pin) => pin.version < skill.currentVersion!).length,
                    updatedAt: skill.lastModified || skill.createdAt,
                    ...(skill.description && { description: skill.description }),
                    ...(current.changeNote && { changeNote: current.changeNote }),
                    ...(user && { updatedBy: user.displayName || user.email }),
                }];
            }),
        };
    }

    private async requireSkill(tenantId: string, skillId: string, tx?: ITransaction) {
        const skill = await this.db.use(Skill, tx).getOne({ _eq: { skillId } });
        if (!skill || skill.removed || skill.tenantId !== tenantId) throw Errors.NOT_FOUND("Skill not found");
        return skill;
    }

    private async changed(tenantId: string, tx?: ITransaction) {
        //-- the page; and key sync (a new version is sealed for the company key only: the browser adds its agents)
        await this.realtime.publish(tenantId, RealtimeEventType.SKILLS, { tx });
        await this.realtime.publish(tenantId, RealtimeEventType.KEY_SYNC, { tx });
    }

    private async addVersion(skillId: string, version: number, body: SaveCompanySkillBody, tx?: ITransaction) {
        if (!body.content) throw Errors.BAD_USER_INPUT("A skill needs its instructions");
        const changeNote = text(body.changeNote, COMPANY_SKILL_CHANGE_NOTE_MAX) || (version === 1 ? "First version." : undefined);
        await this.db.use(SkillVersion, tx).createOne({ skillId, version, status: SkillVersionStatus.PUBLISHED, content: body.content, ...(changeNote && { changeNote }), publishedAt: Date.now() });
    }

    async create(tenantId: string, userId: string, body: SaveCompanySkillBody, tx?: ITransaction) {
        const displayName = text(body.displayName, COMPANY_SKILL_NAME_MAX);
        if (!displayName) throw Errors.BAD_USER_INPUT("A skill needs a name");
        if (body.version !== 1) throw Errors.BAD_USER_INPUT("A new skill starts at version 1");
        //-- company skill ids are their own namespace (t-…), chosen in the browser: its versions are sealed under it
        const skillId = body.skillId || "";
        if (!COMPANY_SKILL_ID.test(skillId)) throw Errors.BAD_USER_INPUT("A company skill's id is t-<name>-<6 hex>");
        if (await this.db.use(Skill, tx).getOne({ _eq: { skillId } }, { projection: ["id"] })) throw Errors.BAD_USER_INPUT("That skill id is taken: try again");
        await this.addVersion(skillId, 1, body, tx);
        await this.db.use(Skill, tx).createOne({
            skillId,
            displayName,
            ...(text(body.description, COMPANY_SKILL_DESCRIPTION_MAX) && { description: text(body.description, COMPANY_SKILL_DESCRIPTION_MAX) }),
            needs: [],
            currentVersion: 1,
            tenantId,
            updatedBy: userId,
        });
        await this.changed(tenantId, tx);
        return skillId;
    }

    //-- name and description change in place; new instructions are a new version, and agents with auto-update move
    async update(tenantId: string, userId: string, skillId: string, body: SaveCompanySkillBody, tx?: ITransaction) {
        const skill = await this.requireSkill(tenantId, skillId, tx);
        const displayName = text(body.displayName, COMPANY_SKILL_NAME_MAX);
        if (!displayName) throw Errors.BAD_USER_INPUT("A skill needs a name");
        const next = (skill.currentVersion || 0) + 1;
        if (body.content) {
            if (body.version !== next) throw Errors.BAD_USER_INPUT(`The new version is ${next}: seal it for that version`);
            await this.addVersion(skillId, next, body, tx);
        }
        await this.db
            .use(Skill, tx)
            .updateById(skill.id, clearable<Skill>({ displayName, description: text(body.description, COMPANY_SKILL_DESCRIPTION_MAX) ?? null, updatedBy: userId, ...(body.content && { currentVersion: next }) }));
        if (body.content) await this.adminSkills.rolloutVersion(skillId, next, tenantId, tx);
        await this.changed(tenantId, tx);
    }

    //-- out of the pickers, and off every agent that has it
    async retire(tenantId: string, skillId: string, tx?: ITransaction) {
        const skill = await this.requireSkill(tenantId, skillId, tx);
        await this.db.use(Skill, tx).updateById(skill.id, { removed: true });
        const agents = await this.db.use(Agent, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "skills"] });
        for (const agent of agents) {
            const kept = (agent.skills || []).filter((ref) => parseSkillRef(ref).skillId !== skillId);
            if (kept.length !== (agent.skills || []).length) await this.db.use(Agent, tx).updateById(agent.id, { skills: kept });
        }
        await this.changed(tenantId, tx);
    }
}
