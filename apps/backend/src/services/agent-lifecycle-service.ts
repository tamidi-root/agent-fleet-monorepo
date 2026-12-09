import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import { ActivityObjectType, Agent, AgentChannel, AgentConnection, AgentGitKey, AgentJob, AgentMailbox, AgentStatus, Computer, InboxDelivery, isAgentInactive, Project, WindDownIntent } from "common";

import { Errors } from "../utils/errors";
import { ActivityService } from "./activity-service";
import { AgentPeriodService } from "./agent-period-service";
import { AgentQueueService } from "./agent-queue-service";
import { AgentService } from "./agent-service";
import { ComputerService } from "./computer-service";
import { PlatformTokenService } from "./platform-token-service";

//-- Agent fields that can be cleared: the ORM unsets a field written as null.
type AgentUpdate = { [K in keyof Agent]?: Agent[K] | null };

//-- who asked: a member of the company
export interface Actor {
    id: string;
    email?: string;
}

//-- an agent in the middle of something it should finish before it stops
const BUSY = [AgentStatus.WORKING, AgentStatus.REVIEWING];

//-- the status an agent waits in while it winds down, per intent
const WINDING_DOWN: Record<WindDownIntent, AgentStatus> = {
    [WindDownIntent.TAKE_BACK]: AgentStatus.RETURNING,
    [WindDownIntent.DEACTIVATE]: AgentStatus.DEACTIVATING,
};

//-- Taking back a computer, deactivating, reactivating and deleting an agent. Taking back and deactivating
//-- share the wind-down: an agent in the middle of work is asked to finish its current step, push its work,
//-- write its handoff and sync its memory first; once it has (or the owner says not to wait), the step completes.
@Register()
export class AgentLifecycleService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly agentService: AgentService,
        private readonly computerService: ComputerService,
        private readonly activityService: ActivityService,
        private readonly periodService: AgentPeriodService,
        private readonly queues: AgentQueueService,
        private readonly platformTokens: PlatformTokenService,
    ) {
        super(db);
    }

    private async save(id: string, update: AgentUpdate, tx: ITransaction) {
        await this.db.use(Agent, tx).updateById(id, update as Partial<Agent>);
    }

    private log(agent: Agent, actor: Actor, verb: string, tx: ITransaction) {
        return this.activityService.log(
            { tenantId: agent.tenantId, verb, object: agent.name, objectType: ActivityObjectType.AGENT, objectId: agent.id, actor: actor.email, actorUserId: actor.id },
            tx,
        );
    }

    //-- Starts a wind-down for `intent`. An agent that is not working completes at once; one that is waits in
    //-- RETURNING / DEACTIVATING until it reports done (or the owner finishes it). Returns whether it completed.
    async windDown(agent: Agent, intent: WindDownIntent, actor: Actor, tx: ITransaction) {
        if (agent.windDown) {
            throw Errors.BAD_USER_INPUT(`${agent.name} is already finishing its work`);
        }

        if (!BUSY.includes(agent.status)) {
            await this.complete(agent, intent, actor, tx);
            return true;
        }

        //-- TODO(agent runtime): deliver the request through the agent's direct line; the runtime reports back
        //-- through the same completion
        await this.save(agent.id, { status: WINDING_DOWN[intent], windDown: intent, windDownSince: Date.now() }, tx);
        await this.log(agent, actor, intent === WindDownIntent.TAKE_BACK ? "asked to finish its work before its computer is taken back" : "asked to finish its work before it is deactivated", tx);
        return false;
    }

    //-- the agent reported done, or the owner chose not to wait
    async finishWindDown(agent: Agent, actor: Actor, tx: ITransaction) {
        if (!agent.windDown) {
            throw Errors.BAD_USER_INPUT(`${agent.name} is not finishing any work`);
        }
        await this.complete(agent, agent.windDown, actor, tx);
    }

    private async complete(agent: Agent, intent: WindDownIntent, actor: Actor, tx: ITransaction) {
        if (intent === WindDownIntent.TAKE_BACK) {
            if (agent.computerId) {
                const computer = await this.db.use(Computer, tx).getById(agent.computerId, { projection: ["id", "name"] });
                await this.computerService.release(agent.computerId, agent.id, tx);
                await this.activityService.log(
                    {
                        tenantId: agent.tenantId,
                        verb: "took back computer",
                        object: `${computer?.name ?? ""} ← ${agent.name}`,
                        objectType: ActivityObjectType.COMPUTER,
                        objectId: agent.computerId,
                        actor: actor.email,
                        actorUserId: actor.id,
                    },
                    tx,
                );
            }
            //-- a deactivated agent that gives its computer back stays deactivated
            const status = agent.status === AgentStatus.DEACTIVATED ? AgentStatus.DEACTIVATED : AgentStatus.NO_COMPUTER;
            await this.save(agent.id, { computerId: null, computerSince: null, status, windDown: null, windDownSince: null }, tx);
            return;
        }

        await this.save(agent.id, { status: AgentStatus.DEACTIVATED, windDown: null, windDownSince: null }, tx);
        //-- its git key is no longer used: marked for the tenant owner to remove from their accounts (a new one is made if
        //-- it comes back)
        await this.db.use(AgentGitKey, tx).updateMany({ _eq: { agentId: agent.id } }, { toRemove: true });
        //-- not billed while deactivated
        await this.periodService.close(agent.id, Date.now(), tx);
        await this.log(agent, actor, "deactivated", tx);
        //-- it can't spend mana while deactivated
        await this.platformTokens.setAgentBlocked(agent.id, true);
    }

    //-- Take back computer: wind down, then the computer is free for another agent.
    async takeBack(agent: Agent, actor: Actor, tx: ITransaction) {
        if (!agent.computerId) {
            throw Errors.BAD_USER_INPUT(`${agent.name} has no computer`);
        }
        return await this.windDown(agent, WindDownIntent.TAKE_BACK, actor, tx);
    }

    //-- Deactivate: wind down, then it takes no new project, task or computer. It keeps its computer and stays
    //-- on its projects, marked inactive.
    async deactivate(agent: Agent, actor: Actor, tx: ITransaction) {
        if (isAgentInactive(agent.status)) {
            return true;
        }
        return await this.windDown(agent, WindDownIntent.DEACTIVATE, actor, tx);
    }

    //-- Reactivate: back to work where it was; also cancels a deactivation that is still waiting.
    async reactivate(agent: Agent, actor: Actor, tx: ITransaction) {
        if (!isAgentInactive(agent.status)) {
            throw Errors.BAD_USER_INPUT(`${agent.name} is not deactivated`);
        }
        const status = agent.computerId ? AgentStatus.AVAILABLE : AgentStatus.NO_COMPUTER;
        await this.save(agent.id, { status, windDown: null, windDownSince: null }, tx);
        await this.periodService.open(agent, Date.now(), tx);
        await this.log(agent, actor, "reactivated", tx);
        await this.platformTokens.setAgentBlocked(agent.id, false);
    }

    //-- Delete: only an agent that never worked nor received messages. It leaves its projects, its computer is
    //-- free again; the record stays for billing and audit.
    async delete(agent: Agent, actor: Actor, tx: ITransaction) {
        if (await this.agentService.hasHistory(agent, tx)) {
            throw Errors.AGENT_HAS_HISTORY(`${agent.name} has already worked or received messages, so it can only be deactivated`);
        }

        if (agent.computerId) {
            await this.computerService.release(agent.computerId, agent.id, tx);
        }

        const projects = await this.db
            .use(Project, tx)
            .getRecords({ _and: [{ _eq: { tenantId: agent.tenantId } }, { _or: [{ _eq: { pmId: agent.id } }, { _in: { engineerIds: [agent.id] } }] }] });
        for (const project of projects) {
            await this.db.use(Project, tx).updateById(project.id, {
                ...(project.pmId === agent.id && { pmId: null }),
                engineerIds: (project.engineerIds || []).filter((id) => id !== agent.id),
            } as Partial<Project>);
        }

        await this.save(
            agent.id,
            { status: AgentStatus.DELETED, deletedAt: Date.now(), computerId: null, computerSince: null, windDown: null, windDownSince: null },
            tx,
        );
        await this.periodService.close(agent.id, Date.now(), tx);
        await this.log(agent, actor, "deleted", tx);
        //-- its platform key goes
        await this.platformTokens.revokeAgent(agent.id);
        //-- what it was still to get (outbox rows) goes with it, so the sweeper never makes its queues again
        await this.db.use(InboxDelivery, tx).deleteMany({ _eq: { agentId: agent.id } });
        //-- its jobs: nobody would run them again
        await this.db.use(AgentJob, tx).deleteMany({ _eq: { agentId: agent.id } });
        //-- its Slack and Lark apps' credentials (the apps themselves are the tenant owner's to remove there)
        await this.db.use(AgentChannel, tx).deleteMany({ _eq: { agentId: agent.id } });
        //-- its git key and its identities on code hosts (the tenant owner removes the key and the apps there)
        await this.db.use(AgentGitKey, tx).deleteMany({ _eq: { agentId: agent.id } });
        //-- the inboxes it was given (the IMAP connectors stay the company's)
        await this.db.use(AgentMailbox, tx).deleteMany({ _eq: { agentId: agent.id } });
        await this.db.use(AgentConnection, tx).deleteMany({ _eq: { agentId: agent.id } });
        //-- its inbox queues (an agent that never worked has nothing in them); a leftover queue only holds pointers
        await this.queues.remove(agent.id).catch(() => undefined);
    }
}
