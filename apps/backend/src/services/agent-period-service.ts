import { AbstractModel, Column, Index, Model, Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

//-- A stretch of time an agent is active, which is what members are billed for (design notes §14a): opened when
//-- it is hired or reactivated, closed when it is deactivated (DEACTIVATED, not while it is still finishing its
//-- work) or deleted. Backend-only.
@Model()
@Index([
    ["tenantId", 1],
    ["agentId", 1],
])
export class AgentActivePeriod extends AbstractModel {
    @Column({ isRequired: true })
    tenantId!: string;

    @Column({ isRequired: true })
    agentId!: string;

    @Column({ isRequired: true, isTimestamp: true })
    start!: number;

    @Column({ description: "Unset while the agent is still active", isTimestamp: true })
    end?: number;
}

@Register()
export class AgentPeriodService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    //-- the agent becomes active (a period already open stays as it is)
    async open(agent: { id: string; tenantId: string }, at: number, tx: ITransaction) {
        const current = await this.db.use(AgentActivePeriod, tx).getOne({ _eq: { agentId: agent.id, end: undefined } }, { projection: ["id"] });
        if (!current) {
            await this.db.use(AgentActivePeriod, tx).createOne({ tenantId: agent.tenantId, agentId: agent.id, start: at });
        }
    }

    //-- the agent stops being active
    async close(agentId: string, at: number, tx: ITransaction) {
        await this.db.use(AgentActivePeriod, tx).updateMany({ _eq: { agentId, end: undefined } }, { end: at });
    }

    //-- every period of these companies that overlaps [from, …), grouped by agent
    async byAgent(tenantIds: string[], from: number) {
        const periods = await this.db
            .use(AgentActivePeriod)
            .getRecords({ _and: [{ _in: { tenantId: tenantIds } }, { _or: [{ _eq: { end: undefined } }, { _gt: { end: from } }] }] }, { projection: ["tenantId", "agentId", "start", "end"] });

        const grouped = new Map<string, { tenantId: string; periods: { start: number; end?: number }[] }>();
        for (const period of periods) {
            const entry = grouped.get(period.agentId) ?? { tenantId: period.tenantId, periods: [] };
            entry.periods.push({ start: period.start, end: period.end });
            grouped.set(period.agentId, entry);
        }
        return grouped;
    }
}
