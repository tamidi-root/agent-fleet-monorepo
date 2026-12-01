import { IdParam } from "@clairejs/core";
import { Emits } from "../helpers/realtime-emits";
import { AbstractDbAdapter, type ITransaction, PropagationMode, Transactional } from "@clairejs/orm";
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
    ActivityObjectType,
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
    isAgentInactive,
    Role,
    TeamList,
    UpdateAgentBody,
    RealtimeEventType,
} from "common";

import { ActivityService } from "../services/activity-service";
import { type AgentUpdate, AgentService, parseSkillRef } from "../services/agent-service";
import { AgentLifecycleService } from "../services/agent-lifecycle-service";
import { AgentPeriodService } from "../services/agent-period-service";
import { ComputerService } from "../services/computer-service";
import { isSetupDone, TenantService } from "../services/tenant-service";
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
        private readonly computerService: ComputerService,
        private readonly lifecycleService: AgentLifecycleService,
        private readonly periodService: AgentPeriodService,
    ) {
        super(db);
    }

    //-- what the hire forms offer: catalog skills, required and default skills per role, company defaults
    @Get("/agent-catalog")
    @ApiResponse(HireCatalog)
    async getCatalog(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const [skills, roleSkills, hasSecretary, agentCount, maxAgents, setup] = await Promise.all([
            this.agentService.getCatalogSkills(tenant.id),
            this.agentService.getRoleSkills(),
            this.agentService.hasSecretary(tenant.id),
            this.agentService.countTeam(tenant.id),
            this.agentService.getMaxAgents(tenant),
            this.tenantService.setupOf(tenant),
        ]);

        const response: HireCatalog = {
            skills,
            roles: HIREABLE.map((role) => ({
                role,
                required: roleSkills.required(role),
                defaults: roleSkills.defaults(role),
                //-- the company's own skills, for every role
                available: [...roleSkills.available(role), ...skills.filter((skill) => skill.company).map((skill) => skill.skillId)],
            })),
            emailDomain: tenant.emailDomain,
            budgetCents: tenant.agentBudgetCents ?? DEFAULT_AGENT_BUDGET_CENTS,
            hasSecretary,
            agentCount,
            maxAgents,
            setup,
        };

        return ResponseBuilder.json(response).get();
    }

    //-- the company's registered computers; one agent per computer
    @Get("/agent-computers")
    @ApiResponse(ComputerOptions)
    async getComputers(@Raw() req: HttpRequest) {
        const { tenant } = await this.tenantService.requireMember(req);
        const computers = await this.db
            .use(Computer)
            .getRecords({ _and: [{ _eq: { tenantId: tenant.id } }, { _in: { status: [ComputerStatus.ONLINE, ComputerStatus.OFFLINE] } }] }, { order: [{ name: "asc" }] });
        const agentIds = computers.map((computer) => computer.agentId).filter((agentId): agentId is string => !!agentId);
        const agents = agentIds.length ? await this.db.use(Agent).getByIds(agentIds, { projection: ["id", "name"] }) : [];
        const nameOf = new Map(agents.map((agent) => [String(agent.id), agent.name]));

        const response: ComputerOptions = {
            computers: computers.map((computer) => ({
                id: computer.id,
                name: computer.name || "",
                kind: computer.kind,
                os: computer.os,
                arch: computer.arch,
                cores: computer.cores,
                memoryGb: computer.memoryGb,
                status: computer.status,
                agentId: computer.agentId,
                agentName: computer.agentId ? nameOf.get(computer.agentId) : undefined,
                ready: !!computer.containerRuntime,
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
                .getRecords({ _and: [{ _eq: { tenantId: tenant.id } }, { _neq: { status: AgentStatus.DELETED } }] }, { order: [{ createdAt: "asc" }] }),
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
                email: agent.email || "",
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
    @Emits([RealtimeEventType.KEY_SYNC])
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

        //-- the agent is set up with the company's memory and embedding settings of now, and needs a provider and a computer.
        //-- Read outside the transaction: MongoDB doesn't run count in a multi-document transaction.
        if (!isSetupDone(await this.tenantService.setupOf(tenant))) {
            throw Errors.SETUP_INCOMPLETE("Finish the company setup first: AI providers and memory");
        }

        if (body.role === Role.SECRETARY && (await this.agentService.hasSecretary(tenant.id, tx))) {
            throw Errors.SECRETARY_EXISTS("Your company already has a secretary. One per company.");
        }

        const maxAgents = await this.agentService.getMaxAgents(tenant);
        if ((await this.agentService.countTeam(tenant.id, tx)) >= maxAgents) {
            throw Errors.AGENT_LIMIT_REACHED(`Your company can have up to ${maxAgents} agents`);
        }

        //-- deactivated agents keep their mailbox, so the address stays taken; a deleted agent's is free again
        if (await this.db.use(Agent, tx).getOne({ _eq: { tenantId: tenant.id, email } }, { projection: ["id"] })) {
            throw Errors.AGENT_EMAIL_TAKEN(`${email} is already used by another agent`);
        }

        const skills = await this.agentService.pinSkills(tenant.id, body.role, body.skills);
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
                //-- the password is a secret card sealed in the owner's browser (for the tenant key; key sync adds the
                //-- agent's keys): the platform stores it unread
                hasEmailPassword: !!body.emailSecret,
                ...(body.emailSecret && { emailSecret: body.emailSecret }),
                skills,
                autoUpdateSkills: true,
                budgetCents: tenant.agentBudgetCents ?? DEFAULT_AGENT_BUDGET_CENTS,
                spendCents: 0,
                inboxCount: 0,
                //-- the company's memory setting of today (storage + embedding model); later changes don't apply to it
                memorySettingId: tenant.memorySettingId,
            });

            //-- billed from now, while active
            await this.periodService.open(agent, agent.createdAt, tx);
            await this.activityService.log({ tenantId: tenant.id, verb: "hired", object: agent.name, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: user.email, actorUserId: user.id }, tx);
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
    @Emits([RealtimeEventType.KEY_SYNC], { agent: true })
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
            update.skills = await this.agentService.pinSkills(agent.tenantId, agent.role, body.skills, agent.skills);
        }

        //-- see hireAgent: a secret card, stored unread
        if (body.emailSecret) {
            update.hasEmailPassword = true;
            update.emailSecret = body.emailSecret;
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

    //-- Give computer: one agent per computer, one computer per agent (no moving: take back, then give again). The
    //-- claim is a conditional update on the computer record (online, free), so two agents can't get the same
    //-- computer and Remove can't race it.
    @Put("/agent/:id/computer")
    @Emits([RealtimeEventType.KEY_SYNC, RealtimeEventType.COMPUTERS], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentDetail)
    async assignComputer(@Raw() req: HttpRequest, @Params() { id }: IdParam, @Body() body: AssignComputerBody) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        const agent = await this.agentService.requireAgent(tenant.id, id, tx);
        const computer = await this.db
            .use(Computer, tx)
            .getById(body.computerId)
            .catch(() => undefined);

        if (isAgentInactive(agent.status)) {
            throw Errors.AGENT_INACTIVE(`${agent.name} is deactivated. Reactivate it first.`);
        }

        if (agent.windDown) {
            throw Errors.BAD_USER_INPUT(`${agent.name} is still handing back its computer`);
        }

        if (!computer || computer.tenantId !== tenant.id || ![ComputerStatus.ONLINE, ComputerStatus.OFFLINE].includes(computer.status)) {
            throw Errors.NOT_FOUND("Computer not found");
        }

        //-- no moving: the computer is taken back first, then another one is given
        if (agent.computerId && computer.id !== agent.computerId) {
            throw Errors.COMPUTER_UNAVAILABLE(`${agent.name} already has a computer. Take it back first.`);
        }

        if (computer.id !== agent.computerId) {
            if (computer.status !== ComputerStatus.ONLINE) {
                throw Errors.COMPUTER_UNAVAILABLE(`${computer.name} is offline`);
            }
            if (computer.agentId) {
                throw Errors.COMPUTER_UNAVAILABLE(`${computer.name} is already used by another agent`);
            }
            if (!computer.containerRuntime) {
                throw Errors.COMPUTER_UNAVAILABLE(`${computer.name} has no container runtime yet`);
            }
            if (!(await this.computerService.claim(tenant.id, computer.id, agent.id, tx))) {
                throw Errors.COMPUTER_UNAVAILABLE(`${computer.name} was just given to another agent or went offline`);
            }
            await this.save(
                agent.id,
                {
                    computerId: computer.id,
                    computerSince: Date.now(),
                    ...(agent.status === AgentStatus.NO_COMPUTER && { status: AgentStatus.EQUIPPING }),
                },
                tx,
            );
            await this.activityService.log(
                {
                    tenantId: tenant.id,
                    verb: "gave computer",
                    object: `${computer.name} → ${agent.name}`,
                    objectType: ActivityObjectType.COMPUTER,
                    objectId: computer.id,
                    actor: user.email,
                    actorUserId: user.id,
                },
                tx,
            );
        }

        return ResponseBuilder.json(await this.agentService.getDetail(await this.agentService.requireAgent(tenant.id, id, tx))).get();
    }

    //-- Take back computer: the agent winds down first if it is working (status RETURNING until it is done)
    @Del("/agent/:id/computer")
    @Emits([RealtimeEventType.KEY_SYNC, RealtimeEventType.COMPUTERS], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentDetail)
    async takeBackComputer(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.lifecycleService.takeBack(await this.agentService.requireAgent(tenant.id, id, tx), user, tx);
        return ResponseBuilder.json(await this.agentService.getDetail(await this.agentService.requireAgent(tenant.id, id, tx))).get();
    }

    //-- Deactivate: winds down first if it is working (DEACTIVATING until it is done); keeps its computer and projects
    @Post("/agent/:id/deactivate")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentDetail)
    async deactivateAgent(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.lifecycleService.deactivate(await this.agentService.requireAgent(tenant.id, id, tx), user, tx);
        return ResponseBuilder.json(await this.agentService.getDetail(await this.agentService.requireAgent(tenant.id, id, tx))).get();
    }

    @Post("/agent/:id/reactivate")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentDetail)
    async reactivateAgent(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.lifecycleService.reactivate(await this.agentService.requireAgent(tenant.id, id, tx), user, tx);
        return ResponseBuilder.json(await this.agentService.getDetail(await this.agentService.requireAgent(tenant.id, id, tx))).get();
    }

    //-- completes a take back or deactivation without waiting for the agent to report it has finished
    @Post("/agent/:id/wind-down/finish")
    @Transactional(PropagationMode.CREATE_NEW)
    @ApiResponse(AgentDetail)
    async finishWindDown(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.lifecycleService.finishWindDown(await this.agentService.requireAgent(tenant.id, id, tx), user, tx);
        return ResponseBuilder.json(await this.agentService.getDetail(await this.agentService.requireAgent(tenant.id, id, tx))).get();
    }

    //-- Delete: only an agent that never worked nor received messages (AGENT_HAS_HISTORY otherwise)
    @Del("/agent/:id")
    @Emits([RealtimeEventType.KEY_SYNC, RealtimeEventType.COMPUTERS], { agent: true })
    @Transactional(PropagationMode.CREATE_NEW)
    async deleteAgent(@Raw() req: HttpRequest, @Params() { id }: IdParam) {
        const { user, tenant } = await this.tenantService.requireMember(req);
        const tx = await this.getCurrentTransaction();
        await this.lifecycleService.delete(await this.agentService.requireAgent(tenant.id, id, tx), user, tx);
        return ResponseBuilder.json({ ok: true }).get();
    }

    private async save(id: string, update: AgentUpdate, tx?: ITransaction) {
        if (Object.keys(update).length) {
            await this.db.use(Agent, tx).updateById(id, update as Partial<Agent>);
        }
    }
}
