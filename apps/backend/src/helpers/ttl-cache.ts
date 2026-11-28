//-- A tiny per-process cache for values that are read on every request and rarely change (membership,
//-- disabled flags). A warm Lambda container keeps it between invocations.
export class TtlCache<T> {
    private readonly entries = new Map<string, { value: T; expiration: number }>();

    constructor(private readonly ttlMs: number) {}

    async get(key: string, load: () => Promise<T>): Promise<T> {
        const entry = this.entries.get(key);
        if (entry && entry.expiration > Date.now()) {
            return entry.value;
        }

        const value = await load();
        this.entries.set(key, { value, expiration: Date.now() + this.ttlMs });
        return value;
    }

    delete(key: string) {
        this.entries.delete(key);
    }
}
