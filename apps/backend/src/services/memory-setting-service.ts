import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import { Agent, MemorySetting, MemoryStatus, Tenant } from "common";

import {
    embedFieldsOf,
    LOCAL_EMBED_FIELDS,
    type EmbedFields,
    type SettingFields,
    settingKeyOf,
    statusOf,
    type StorageFields,
    storageFieldsOf,
} from "../helpers/memory-setting";
import { type MemoryTarget, MemoryStorageService } from "./memory-storage-service";

//-- connection status of a storage, updated in place on the record it belongs to
export interface ConnectionFields {
    stackId?: string | null;
    connectionHash?: string | null;
    verifiedAt?: number | null;
    disconnectedAt?: number | null;
}

type SettingUpdate = { [K in keyof MemorySetting]?: MemorySetting[K] | null };
const settingUpdate = (update: SettingUpdate) => update as Partial<MemorySetting>;

const fieldsOf = (setting?: MemorySetting): SettingFields => (setting ? { ...storageFieldsOf(setting), ...embedFieldsOf(setting) } : { ...LOCAL_EMBED_FIELDS });

const isDuplicate = (err: unknown) => typeof err === "object" && err !== null && "code" in err && (err as { code?: number }).code === 11000;

//-- MemorySetting records (design/memory-settings-plan.md): the company points at its default, each agent at the one it
//-- was set up with. A save with no change writes nothing; a change points at the company's record with those exact
//-- values if there is one, else a new one. Only the connection status of a record changes in place.
@Register()
export class MemorySettingService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly storage: MemoryStorageService,
    ) {
        super(db);
    }

    async byId(id?: string, tx?: ITransaction) {
        return id ? await this.db.use(MemorySetting, tx).getById(id) : undefined;
    }

    //-- the company's default, for agents set up from now on
    async defaultOf(tenant: Tenant, tx?: ITransaction) {
        return await this.byId(tenant.memorySettingId, tx);
    }

    //-- the record of the company with exactly these setting fields, created if there is none
    async findOrCreate(tenantId: string, fields: SettingFields, tx?: ITransaction): Promise<MemorySetting> {
        const settingKey = settingKeyOf(fields);
        const existing = await this.db.use(MemorySetting, tx).getOne({ _eq: { tenantId, settingKey } });
        if (existing) {
            return existing;
        }

        try {
            return await this.db.use(MemorySetting, tx).createOne({ tenantId, settingKey, ...storageFieldsOf(fields), ...embedFieldsOf(fields) });
        } catch (err) {
            //-- created at the same moment by another request: the unique index keeps one
            const created = isDuplicate(err) && (await this.db.use(MemorySetting, tx).getOne({ _eq: { tenantId, settingKey } }));
            if (created) {
                return created;
            }
            throw err;
        }
    }

    //-- Changes the company's default: storage and/or embeddings, plus the connection status of the resulting storage.
    //-- Returns whether a setting field changed. Agents set up before storage was ever chosen take the new storage.
    async changeDefault(tenant: Tenant, change: { storage?: StorageFields; embedding?: EmbedFields; connection?: ConnectionFields }, tx?: ITransaction) {
        const current = await this.defaultOf(tenant, tx);
        const fields: SettingFields = {
            ...fieldsOf(current),
            ...(change.storage && storageFieldsOf(change.storage)),
            ...(change.embedding && embedFieldsOf(change.embedding)),
        };
        const changed = !current || current.settingKey !== settingKeyOf(fields);

        let setting = changed ? await this.findOrCreate(tenant.id, fields, tx) : current;
        if (change.connection) {
            await this.db.use(MemorySetting, tx).updateById(setting.id, settingUpdate(change.connection));
            setting = { ...setting, ...change.connection } as MemorySetting;
        }

        if (changed) {
            await this.db.use(Tenant, tx).updateById(tenant.id, { memorySettingId: setting.id });
            tenant.memorySettingId = setting.id;
        }

        if (!current?.provider && setting.provider) {
            await this.adoptStorage(tenant.id, setting, tx);
        }

        return { setting, changed };
    }

    //-- agents set up before the company chose a storage have no memory anywhere yet: they take the storage as is,
    //-- keeping their own embedding model
    private async adoptStorage(tenantId: string, setting: MemorySetting, tx?: ITransaction) {
        const agents = await this.db.use(Agent, tx).getRecords({ _eq: { tenantId } }, { projection: ["id", "memorySettingId"] });
        for (const agent of agents) {
            const own = await this.byId(agent.memorySettingId, tx);
            if (own?.provider) continue;
            const adopted = await this.findOrCreate(tenantId, { ...storageFieldsOf(setting), ...embedFieldsOf(own ?? LOCAL_EMBED_FIELDS) }, tx);
            await this.db.use(Agent, tx).updateById(agent.id, { memorySettingId: adopted.id });
        }
    }

    //-- the storage behind a record, for agents' sessions; unset until it is chosen and working
    targetOf(tenant: Tenant, setting?: MemorySetting): MemoryTarget | undefined {
        if (!setting || statusOf(setting) !== MemoryStatus.ACTIVE) {
            return undefined;
        }
        return this.storage.targetFor(tenant, setting);
    }

    async updateConnection(id: string, connection: ConnectionFields, tx?: ITransaction) {
        await this.db.use(MemorySetting, tx).updateById(id, settingUpdate(connection));
    }
}
