import { type Envelope, openJson, sealJson, type TenantKeys, tenantReader, tenantRecipient, tenantVerifier, tenantWriter } from "common";

//-- The unlocked tenant key (design/encryption-plan.md §2). Private halves are non-extractable CryptoKeys: this page
//-- can use them but never read them out. They are kept in IndexedDB so the same device doesn't ask again, and
//-- dropped on sign-out. Everything is sealed to and opened with this key only: the browser never trusts a public
//-- key the platform serves for it.

const DATABASE = "agent-fleet-keys";
const STORE = "tenant-keys";

const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DATABASE, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

const withStore = async <T,>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) => {
    const database = await open();
    try {
        return await new Promise<T>((resolve, reject) => {
            const tx = database.transaction(STORE, mode);
            const request = run(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(request.result);
            tx.onerror = () => reject(tx.error);
        });
    } finally {
        database.close();
    }
};

let unlocked: { tenantId: string; keys: TenantKeys } | undefined;

//-- The key kept on this device for the company, if it is the company's current key.
export const restoreKeys = async (tenantId: string, fingerprint: string) => {
    if (unlocked?.tenantId === tenantId && unlocked.keys.id === fingerprint) return true;
    const stored = await withStore<TenantKeys | undefined>("readonly", (store) => store.get(tenantId)).catch(() => undefined);
    if (stored?.id !== fingerprint) return false;
    unlocked = { tenantId, keys: stored };
    return true;
};

//-- Without IndexedDB (some private windows) the key stays in this tab only.
export const keepKeys = async (tenantId: string, keys: TenantKeys) => {
    unlocked = { tenantId, keys };
    await withStore("readwrite", (store) => store.put(keys, tenantId)).catch(() => undefined);
};

export const forgetKeys = async () => {
    unlocked = undefined;
    await withStore("readwrite", (store) => store.clear()).catch(() => undefined);
};

const current = () => {
    if (!unlocked) throw new Error("The company key is locked");
    return unlocked;
};

export const sealContent = (value: unknown, context: string): Promise<Envelope> => {
    const { keys } = current();
    return sealJson(value, { context, recipients: [tenantRecipient(keys)], writer: tenantWriter(keys) });
};

export const openContent = (envelope: Envelope, context: string): Promise<unknown> => {
    const { keys } = current();
    return openJson(envelope, { context, reader: tenantReader(keys), verify: tenantVerifier(keys) });
};

//-- whether this browser holds the company key now (it can be locked again while the console is open)
export const isUnlocked = () => !!unlocked;

//-- The company the unlocked key belongs to; contexts are built from it, not from what the page was given.
export const unlockedTenantId = () => current().tenantId;

//-- The unlocked tenant key itself (key sync, endorsements, the fingerprint in the register command): taken from what
//-- this browser holds, never from what the platform says the company key is.
export const unlockedKeys = () => current().keys;
