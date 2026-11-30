import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    Agent,
    AgentKey,
    type AgentKeyInfo,
    agentKeyClaim,
    agentKeyId,
    AgentKeyStatus,
    Computer,
    ComputerStatus,
    fromBase64Url,
    type HostAgent,
    type HostAgentKeyBody,
    type HostTenantKey,
    TenantKey,
    verifyAgentKeyEndorsement,
} from "common";

import { Errors } from "../utils/errors";

const REGISTERED = [ComputerStatus.ONLINE, ComputerStatus.OFFLINE];

//-- The key directory (design/encryption-plan.md §2): fleet-host makes one key pair per agent per computer and sends the
//-- public halves; the owner's browser endorses them with the tenant key; writers wrap data keys only to endorsed keys.
//-- A key is in use only while its agent still has that computer.
@Register()
export class AgentKeyService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    async tenantKey(tenantId: string, tx?: ITransaction): Promise<HostTenantKey | undefined> {
        const key = await this.db.use(TenantKey, tx).getOne({ _eq: { tenantId } });
        return key && { fingerprint: key.fingerprint, encryptionPublicKey: key.encryptionPublicKey, signingPublicKey: key.signingPublicKey };
    }

    //-- keys whose agent still has the computer (assignment is checked here, not only by revocation)
    private async current(tenantId: string, statuses: AgentKeyStatus[], tx?: ITransaction) {
        const keys = await this.db.use(AgentKey, tx).getRecords({ _and: [{ _eq: { tenantId } }, { _in: { status: statuses } }] }, { order: [{ createdAt: "asc" }] });
        if (!keys.length) return [];
        const computers = await this.db.use(Computer, tx).getByIds([...new Set(keys.map((key) => key.computerId))], { projection: ["id", "agentId", "status", "name"] });
        const assigned = (key: AgentKey) => computers.some((computer) => computer.id === key.computerId && computer.agentId === key.agentId && REGISTERED.includes(computer.status));
        return keys.filter(assigned).map((key) => ({ key, computer: computers.find((computer) => computer.id === key.computerId)! }));
    }

    async list(tenantId: string, statuses = [AgentKeyStatus.PENDING, AgentKeyStatus.ACTIVE], tx?: ITransaction): Promise<AgentKeyInfo[]> {
        const current = await this.current(tenantId, statuses, tx);
        const agents = current.length ? await this.db.use(Agent, tx).getByIds([...new Set(current.map(({ key }) => key.agentId))], { projection: ["id", "name"] }) : [];
        return current.map(({ key, computer }) => ({
            id: key.id,
            agentId: key.agentId,
            agentName: agents.find((agent) => agent.id === key.agentId)?.name ?? "",
            computerId: key.computerId,
            computerName: computer.name ?? "",
            keyId: key.keyId,
            encryptionPublicKey: key.encryptionPublicKey,
            signingPublicKey: key.signingPublicKey,
            status: key.status,
            ...(key.endorsement ? { endorsement: key.endorsement } : {}),
            createdAt: key.createdAt,
        }));
    }

    //-- The owner's browser signed the key's claim with the tenant key. Checked here too, so a bad signature never
    //-- reaches fleet-host or other writers (they check again themselves).
    async endorse(tenantId: string, id: string, endorsement: string, tx?: ITransaction) {
        const key = await this.db.use(AgentKey, tx).getById(id).catch(() => undefined);
        if (!key || key.tenantId !== tenantId || key.status === AgentKeyStatus.REVOKED) {
            throw Errors.NOT_FOUND("Agent key not found");
        }
        const tenantKey = await this.tenantKey(tenantId, tx);
        if (!tenantKey || !(await verifyAgentKeyEndorsement(tenantKey.signingPublicKey, await agentKeyClaim(tenantKey.fingerprint, key), endorsement))) {
            throw Errors.BAD_USER_INPUT("The endorsement doesn't match the company key");
        }
        if (key.status === AgentKeyStatus.PENDING) {
            await this.db.use(AgentKey, tx).updateById(key.id, { status: AgentKeyStatus.ACTIVE, endorsement, endorsedAt: Date.now() });
        }
    }

    //-- fleet-host's key for the agent it runs. A new key replaces the agent's older keys on that computer.
    async submit(host: { computerId: string; tenantId: string }, body: HostAgentKeyBody, tx?: ITransaction) {
        const computer = await this.db.use(Computer, tx).getById(host.computerId, { projection: ["id", "tenantId", "agentId", "status"] });
        if (!computer || computer.tenantId !== host.tenantId || computer.agentId !== body.agentId) {
            throw Errors.BAD_USER_INPUT("That agent doesn't run on this computer");
        }
        const encryptionPublicKey = fromBase64Url(body.encryptionPublicKey);
        const signingPublicKey = fromBase64Url(body.signingPublicKey);
        if (encryptionPublicKey.length !== 32 || signingPublicKey.length !== 32) {
            throw Errors.BAD_USER_INPUT("Agent keys are raw X25519 and Ed25519 public keys");
        }
        const keyId = await agentKeyId(encryptionPublicKey, signingPublicKey);

        const existing = await this.db.use(AgentKey, tx).getOne({ _eq: { keyId } });
        if (existing) {
            if (existing.tenantId !== host.tenantId || existing.computerId !== host.computerId || existing.agentId !== body.agentId) {
                throw Errors.BAD_USER_INPUT("That key belongs to another agent");
            }
            if (existing.status !== AgentKeyStatus.REVOKED) return { keyId, status: existing.status };
            throw Errors.BAD_USER_INPUT("That key was revoked: make a new one");
        }

        await this.revoke({ computerId: host.computerId, agentId: body.agentId }, tx);
        await this.db.use(AgentKey, tx).createOne({
            tenantId: host.tenantId,
            agentId: body.agentId,
            computerId: host.computerId,
            keyId,
            encryptionPublicKey: body.encryptionPublicKey,
            signingPublicKey: body.signingPublicKey,
            status: AgentKeyStatus.PENDING,
        });
        return { keyId, status: AgentKeyStatus.PENDING };
    }

    //-- what fleet-host runs: the computer's agent and its newest key there
    async hostAgents(host: { computerId: string; tenantId: string }, tx?: ITransaction): Promise<HostAgent[]> {
        const computer = await this.db.use(Computer, tx).getById(host.computerId, { projection: ["agentId", "tenantId"] });
        if (!computer?.agentId || computer.tenantId !== host.tenantId) return [];
        const keys = await this.db.use(AgentKey, tx).getRecords(
            { _and: [{ _eq: { computerId: host.computerId, agentId: computer.agentId } }, { _in: { status: [AgentKeyStatus.PENDING, AgentKeyStatus.ACTIVE] } }] },
            { order: [{ createdAt: "desc" }], limit: 1 },
        );
        const key = keys[0];
        return [{ agentId: computer.agentId, ...(key && { key: { keyId: key.keyId, status: key.status, ...(key.endorsement ? { endorsement: key.endorsement } : {}) } }) }];
    }

    //-- the agent left the computer (take back, forced take back, deletion): its keys there stop being used
    async revoke(where: { computerId: string; agentId: string }, tx?: ITransaction) {
        await this.db
            .use(AgentKey, tx)
            .updateMany({ _and: [{ _eq: where }, { _in: { status: [AgentKeyStatus.PENDING, AgentKeyStatus.ACTIVE] } }] }, { status: AgentKeyStatus.REVOKED, revokedAt: Date.now() });
    }
}
