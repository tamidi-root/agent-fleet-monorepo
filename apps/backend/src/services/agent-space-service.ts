import { Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import type { Agent, Tenant } from "common";

import { Errors } from "../utils/errors";
import { MemorySettingService } from "./memory-setting-service";
import { MemoryStorageService } from "./memory-storage-service";

export type SpaceAccess = "read" | "write";

//-- An agent's space: where its memory, knowledge documents, chat files and task files live. Callers decide WHO may
//-- touch WHICH object (those are rules: the chat's owner, a task's chain); this service only answers "a short-lived
//-- link to read or write this object in this agent's space". Which storage backs the space (platform storage, the
//-- company's own bucket, …) and how a link is made stay behind it.
@Register()
export class AgentSpaceService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly settings: MemorySettingService,
        private readonly storage: MemoryStorageService,
    ) {
        super(db);
    }

    async link(tenant: Tenant, agent: Pick<Agent, "id" | "memorySettingId">, key: string, access: SpaceAccess) {
        const target = this.settings.targetOf(tenant, await this.settings.byId(agent.memorySettingId));
        if (!target) throw Errors.MEMORY_NOT_READY("This agent has no working storage");
        return await this.storage.presign(target, agent.id, access === "write" ? "PUT" : "GET", key);
    }
}
