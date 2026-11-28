import { CachedDataContainer, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import { SystemSetting } from "common";

//-- One SystemSetting record. ADMIN_EMAIL is cached briefly because every admin request checks it.
@Register()
export class SystemSettingService extends AbstractService {
    private readonly adminEmail: CachedDataContainer<string, []>;

    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);

        this.adminEmail = new CachedDataContainer(
            async () => (await this.getSettings())?.ADMIN_EMAIL?.trim().toLowerCase() || "",
            undefined,
            30000,
        );
    }

    async getSettings(): Promise<SystemSetting | undefined> {
        const records = await this.db.use(SystemSetting).getRecords({}, { limit: 1 });
        return records[0];
    }

    async saveSettings(update: Partial<SystemSetting>) {
        const current = await this.getSettings();
        let id = current?.id;

        if (id) {
            await this.db.use(SystemSetting).updateById(id, update);
        } else {
            id = (await this.db.use(SystemSetting).createOne(update)).id;
        }

        await this.adminEmail.resetCache();
        return await this.db.use(SystemSetting).getById(id);
    }

    async isAdminEmail(email?: string) {
        const adminEmail = await this.adminEmail.getValue();
        return !!email && !!adminEmail && email.trim().toLowerCase() === adminEmail;
    }
}
