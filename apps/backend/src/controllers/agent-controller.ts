import { IdParam } from "@clairejs/core";
import { AbstractDbAdapter, PropagationMode, Transactional } from "@clairejs/orm";
import {
    AbstractHttpController,
    ApiResponse,
    Body,
    Controller,
    Del,
    Get,
    type HttpRequest,
    Params,
    Post,
    Put,
    Raw,
    ResponseBuilder,
} from "@clairejs/server";

import {
    Agent,
    AgentDetail,
    AgentStatus,
    AssignComputerBody,
    Computer,
    ComputerOptions,
    ComputerStatus,
    DEFAULT_AGENT_BUDGET_CENTS,
    HireAgentBody,
    HireAgentResponse,
    HireCatalog,
    Role,
    ROLE_MODEL_ALIAS,
    TeamList,
    UpdateAgentBody,
} from "common";

import { ActivityService } from "../services/activity-service";
import { type AgentUpdate, AgentService, parseSkillRef } from "../services/agent-service";
import { TenantService } from "../services/tenant-service";
import { UploadService } from "../services/upload-service";
import { Errors } from "../utils/errors";

const HIREABLE = [Role.SECRETARY, Role.PROJECT_MANAGER, Role.ENGINEER];
const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;
const AVATAR_FOLDER = "avatars/agent";

@Controller()
export class AgentController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly tenantService: TenantService,
        private readonly agentService: AgentService,
        private readonly activityService: ActivityService,
        private readonly uploadService: UploadService,
    ) {
        super(db);
    }

    //-- what the hire forms offer: catalog skills, required and default skills per role, company defaults
    @Get("/agent-catalog")
    @ApiResponse(HireCatalog)
    async getCatalog(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const [skills, roleSkills, hasSecretary, agentCount, maxAgents] = await Promise.all([
            this.agentService.getCatalogSkills(),
            this.agentService.getRoleSkills(),
            this.agentService.hasSecretary(tenant.id),
            this.agentService.countTeam(tenant.id),
            this.agentService.getMaxAgents(tenant),
        ]);

        const response: HireCatalog = {
            skills,
            roles: HIREABLE.map((role) => ({
                role,
                required: roleSkills.required(role),
                defaults: roleSkills.defaults(role),
                available: roleSkills.available(role),
                modelAlias: ROLE_MODEL_ALIAS[role],
            })),
            emailDomain: tenant.emailDomain,
            budgetCents: tenant.agentBudgetCents ?? DEFAULT_AGENT_BUDGET_CENTS,
            hasSecretary,
            agentCount,
            maxAgents,
        };

        return ResponseBuilder.json(response).get();
    }

    //-- the company's computers, with the slots its agents take
    @Get("/agent-computers")
    @ApiResponse(ComputerOptions)
    async getComputers(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const [computers, agents] = await Promise.all([
            this.db.use(Computer).getRecords({ _eq: { tenantId: tenant.id } }, { order: [{ name: "asc" }] }),
            this.db.use(Agent).getRecords({ _and: [{ _eq: { tenantId: tenant.id } }, { _neq: { status: AgentStatus.RETIRED } }] }, { projection: ["computerId"] }),
        ]);

        const response: ComputerOptions = {
            computers: computers.map((computer) => ({
                id: computer.id,
                name: computer.name,
                kind: computer.kind,
                os: computer.os,
                status: computer.status,
                slots: computer.slots,
                used: agents.filter((agent) => agent.computerId === computer.id).length,
                browser: !!computer.browser,
                dockerInSandbox: !!computer.dockerInSandbox,
                lastSeenAt: computer.lastSeenAt,
            })),
        };

        return ResponseBuilder.json(response).get();
    }

    @Get("/agent")
    @ApiResponse(TeamList)
    async listAgents(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const [agents, computers, projectOf] = await Promise.all([
            this.db
                .use(Agent)
                .getRecords({ _and: [{ _eq: { tenantId: tenant.id } }, { _neq: { status: AgentStatus.RETIRED } }] }, { order: [{ createdAt: "asc" }] }),
            this.db.use(Computer).getRecords({ _eq: { tenantId: tenant.id } }, { projection: ["id", "name"] }),
            this.agentService.projectNames(tenant.id),
        ]);
        const avatarUrls = await this.uploadService.publicUrls(agents.map((agent) => agent.avatar));

        const response: TeamList = {
            agents: agents.map((agent, index) => ({
                id: agent.id,
                name: agent.name,
                role: agent.role,
                status: agent.status,
                email: agent.email,
                avatarUrl: avatarUrls[index],
                activity: agent.activity,
                skills: (agent.skills || []).map((ref) => parseSkillRef(ref).skillId),
                computerName: computers.find((computer) => computer.id === agent.computerId)?.name,
                projectName: projectOf(agent),
                inboxCount: agent.inboxCount || 0,
                spendCents: agent.spendCents || 0,
                budgetCents: agent.budgetCents || 0,
            })),
        };

        return ResponseBuilder.json(response).get();
    }

    @Post("/agent")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(HireAgentResponse)
    async hireAgent(@Raw() req: HttpRequest, @Body() body: HireAgentBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const name = body.name.trim();
        const email = body.email.trim().toLowerCase();

        if (!name) {
            throw Errors.BAD_USER_INPUT("Name is required");
        }

        if (!HIREABLE.includes(body.role)) {
            throw Errors.BAD_USER_INPUT("Unknown role");
        }

        const [localPart, domain] = email.split("@");
        if (!localPart || !LOCAL_PART.test(localPart) || domain !== tenant.emailDomain) {
            throw Errors.BAD_USER_INPUT(`The email must be a mailbox on ${tenant.emailDomain}`);
        }

        if (body.role === Role.SECRETARY && (await this.agentService.hasSecretary(tenant.id, tx))) {
            throw Errors.SECRETARY_EXISTS("Your company already has a secretary. One per company.");
        }

        const maxAgents = await this.agentService.getMaxAgents(tenant);
        if ((await this.agentService.countTeam(tenant.id, tx)) >= maxAgents) {
            throw Errors.AGENT_LIMIT_REACHED(`Your company can have up to ${maxAgents} agents`);
        }

        //-- retired agents keep their mailbox, so the address stays taken
        if (await this.db.use(Agent, tx).getOne({ _eq: { tenantId: tenant.id, email } }, { projection: ["id"] })) {
            throw Errors.AGENT_EMAIL_TAKEN(`${email} is already used by another agent`);
        }

        const skills = await this.agentService.pinSkills(body.role, body.skills);
        //-- the uploaded avatar moves to its final place first; it is removed again if the hire doesn't save
        const avatar = body.avatar ? await this.uploadService.publish(body.avatar, AVATAR_FOLDER) : undefined;

        let agent: Agent;
        try {
            agent = await this.db.use(Agent, tx).createOne({
                tenantId: tenant.id,
                name,
                personality: body.personality?.trim() || undefined,
                avatar,
                role: body.role,
                status: AgentStatus.NO_COMPUTER,
                email,
                //-- The mailbox password belongs in the agent's secrets store, which does not exist yet. Until it
                //-- does, the raw password is never written to Mongo: only the fact that the owner provided one.
                hasEmailPassword: !!body.emailPassword,
                skills,
                autoUpdateSkills: true,
                modelAlias: ROLE_MODEL_ALIAS[body.role],
                budgetCents: tenant.agentBudgetCents ?? DEFAULT_AGENT_BUDGET_CENTS,
                spendCents: 0,
                inboxCount: 0,
            });

            await this.activityService.log({ tenantId: tenant.id, verb: "hired", object: agent.name, actor: user.email }, tx);
        } catch (error) {
            await this.uploadService.remove(avatar);
            throw error;
        }

        const response: HireAgentResponse = { id: agent.id };
        return ResponseBuilder.json(response).get();
    }

    @Get("/agent/:id")
    @ApiResponse(AgentDetail)
    async getAgent(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const agent = await this.agentService.requireAgent(tenant.id, id);
        return ResponseBuilder.json(await this.agentService.getDetail(agent)).get();
    }

    @Put("/agent/:id")
    @ApiResponse(AgentDetail)
    async updateAgent(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: UpdateAgentBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const agent = await this.agentService.requireAgent(tenant.id, id);
        const update: AgentUpdate = {};

        if (body.name !== undefined) {
            const name = body.name.trim();
            if (!name) {
                throw Errors.BAD_USER_INPUT("Name is required");
            }
            update.name = name;
        }

        if (body.personality !== undefined) {
            update.personality = body.personality.trim() || null;
        }

        if (body.budgetCents !== undefined) {
            if (!Number.isInteger(body.budgetCents) || body.budgetCents < 0) {
                throw Errors.BAD_USER_INPUT("The budget must be a whole number of cents, 0 or more");
            }
            update.budgetCents = body.budgetCents;
        }

        if (body.autoUpdateSkills !== undefined) {
            update.autoUpdateSkills = body.autoUpdateSkills;
        }

        if (body.skills !== undefined) {
            update.skills = await this.agentService.pinSkills(agent.role, body.skills, agent.skills);
        }

        //-- see hireAgent: only the flag is stored until the secrets store exists
        if (body.emailPassword) {
            update.hasEmailPassword = true;
        }

        //-- a new avatar replaces the old one; the old file goes once the agent is saved
        if (body.avatar) {
            update.avatar = await this.uploadService.publish(body.avatar, AVATAR_FOLDER);
        } else if (body.removeAvatar) {
            update.avatar = null;
        }

        try {
            await this.save(agent.id, update);
        } catch (error) {
            await this.uploadService.remove(update.avatar ?? undefined);
            throw error;
        }
        if (update.avatar !== undefined && agent.avatar && agent.avatar !== update.avatar) {
            await this.uploadService.remove(agent.avatar);
        }
        return ResponseBuilder.json(await this.agentService.getDetail(await this.agentService.requireAgent(tenant.id, id))).get();
    }

    @Put("/agent/:id/computer")
    @ApiResponse(AgentDetail)
    async assignComputer(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: AssignComputerBody) {
        const { tenant } = await this.tenantService.requireMember(req);
        const agent = await this.agentService.requireAgent(tenant.id, id);
        const computer = await this.db.use(Computer).getById(body.computerId);

        if (agent.status === AgentStatus.RETIRED) {
            throw Errors.BAD_USER_INPUT("The agent is archived");
        }

        if (!computer || computer.tenantId !== tenant.id) {
            throw Errors.NOT_FOUND("Computer not found");
        }

        if (computer.id !== agent.computerId) {
            if (computer.status !== ComputerStatus.ONLINE) {
                throw Errors.COMPUTER_UNAVAILABLE(`${computer.name} is offline`);
            }

            const used = await this.db
                .use(Agent)
                .count({ _and: [{ _eq: { tenantId: tenant.id, computerId: computer.id } }, { _neq: { status: AgentStatus.RETIRED } }] });
            if (computer.slots !== undefined && used >= computer.slots) {
                throw Errors.COMPUTER_UNAVAILABLE(`${computer.name} has no free slots`);
            }
        }

        await this.save(agent.id, {
            computerId: computer.id,
            computerSize: body.size,
            ...(computer.id !== agent.computerId && { computerSince: Date.now() }),
            ...(agent.status === AgentStatus.NO_COMPUTER && { status: AgentStatus.EQUIPPING }),
        });

        return ResponseBuilder.json(await this.agentService.getDetail(await this.agentService.requireAgent(tenant.id, id))).get();
    }

    @Del("/agent/:id/computer")
    @ApiResponse(AgentDetail)
    async takeBackComputer(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { tenant } = await this.tenantService.requireMember(req);
        const agent = await this.agentService.requireAgent(tenant.id, id);

        if (agent.status === AgentStatus.RETIRED) {
            throw Errors.BAD_USER_INPUT("The agent is archived");
        }

        await this.save(agent.id, { computerId: null, computerSize: null, computerSince: null, status: AgentStatus.NO_COMPUTER });
        return ResponseBuilder.json(await this.agentService.getDetail(await this.agentService.requireAgent(tenant.id, id))).get();
    }

    //-- retire the agent: it leaves the team and hands back its computer
    @Post("/agent/:id/archive")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentDetail)
    async archiveAgent(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);

        if (agent.status !== AgentStatus.RETIRED) {
            const update: AgentUpdate = { status: AgentStatus.RETIRED, computerId: null, computerSize: null, computerSince: null };
            await this.db.use(Agent, tx).updateById(agent.id, update as Partial<Agent>);
            await this.activityService.log({ tenantId: tenant.id, verb: "archived", object: agent.name, actor: user.email }, tx);
        }

        return ResponseBuilder.json(await this.agentService.getDetail({ ...agent, status: AgentStatus.RETIRED, computerId: undefined, computerSize: undefined })).get();
    }

    private async save(id: string, update: AgentUpdate) {
        if (Object.keys(update).length) {
            await this.db.use(Agent).updateById(id, update as Partial<Agent>);
        }
    }
}
