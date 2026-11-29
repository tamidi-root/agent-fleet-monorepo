import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import { Activity, type ActivityObjectType, ActivityStatus } from "common";

export interface ActivityEntry {
    tenantId: string;
    verb: string; //-- e.g. "hired", "created project"
    object?: string; //-- e.g. the agent's name, a project name, a PR: a label at the time, not an identity
    objectType?: ActivityObjectType; //-- with objectId: the record the activity is about
    objectId?: string;
    actor?: string; //-- display name; the owner's email when the owner acted
    actorUserId?: string; //-- the member who acted
    agentId?: string; //-- when an agent acted
    projectId?: string;
    status?: ActivityStatus;
}

//-- Appends to the company's activity feed (Activities → All activities).
@Register()
export class ActivityService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    async log(entry: ActivityEntry, tx?: ITransaction) {
        await this.db.use(Activity, tx).createOne({ status: ActivityStatus.DONE, ...entry });
    }
}
