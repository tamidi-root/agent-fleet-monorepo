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
    type ComputerKeyInfo,
    ComputerStatus,
    type CreateAgentKeyBody,
    type Envelope,
    fromBase64Url,
    type HostAgent,
    type HostTenantKey,
    TenantKey,
    verifyAgentKeyEndorsement,
    verifyComputerKeyEndorsement,
} from "common";

import { Errors } from "../utils/errors";
import { clearable } from "./project-service";

const REGISTERED = [ComputerStatus.ONLINE, ComputerStatus.OFFLINE];

//-- The key directory (design/encryption-plan.md §2, §10). A computer registers an X25519 key with a proof made with the
//-- secret from its registration command; the owner's browser checks the proof and pins the key (the tenant key's
//-- endorsement). At Give computer the browser makes the agent's key pair, endorses it and seals its private halves to
//-- the computer's pinned key; fleet-host opens them there. The platform relays all of it and can open none of it.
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

    //-- every key an agent has had, on any computer, revoked ones too: the writers its memory is checked against (what an
    //-- earlier computer wrote stays signed by that computer's key)
    async writersOf(tenantId: string, agentId: string, tx?: ITransaction): Promise<AgentKeyInfo[]> {
        const keys = await this.db.use(AgentKey, tx).getRecords({ _eq: { tenantId, agentId } }, { order: [{ createdAt: "asc" }] });
        if (!keys.length) return [];
        const [agent, computers] = await Promise.all([
            this.db.use(Agent, tx).getById(agentId, { projection: ["id", "name"] }),
            this.db.use(Computer, tx).getByIds([...new Set(keys.map((key) => key.computerId))], { projection: ["id", "name"] }),
        ]);
        return keys.map((key) => ({
            id: key.id,
            agentId: key.agentId,
            agentName: agent?.name ?? "",
            computerId: key.computerId,
            computerName: computers.find((computer) => computer.id === key.computerId)?.name ?? "",
            keyId: key.keyId,
            encryptionPublicKey: key.encryptionPublicKey,
            signingPublicKey: key.signingPublicKey,
            status: key.status,
            ...(key.endorsement ? { endorsement: key.endorsement } : {}),
            createdAt: key.createdAt,
        }));
    }

    //-- the company's computers and their keys, for the owner's browser to pin and seal to
    async computerKeys(tenantId: string, tx?: ITransaction): Promise<ComputerKeyInfo[]> {
        const computers = await this.db
            .use(Computer, tx)
            .getRecords({ _and: [{ _eq: { tenantId } }, { _in: { status: [ComputerStatus.INVITED, ...REGISTERED] } }] }, { order: [{ createdAt: "asc" }] });
        return computers.map((computer) => ({
            computerId: computer.id,
            name: computer.name ?? "",
            ...(computer.agentId && { agentId: computer.agentId }),
            ...(computer.encryptionPublicKey && { encryptionPublicKey: computer.encryptionPublicKey }),
            ...(computer.encryptionKeyProof && { encryptionKeyProof: computer.encryptionKeyProof }),
            ...(computer.encryptionKeyEndorsement && { encryptionKeyEndorsement: computer.encryptionKeyEndorsement }),
            ...(computer.keySecret && { keySecret: computer.keySecret }),
        }));
    }

    private async requireComputer(tenantId: string, id: string, tx?: ITransaction) {
        const computer = await this.db.use(Computer, tx).getById(id).catch(() => undefined);
        if (!computer || computer.tenantId !== tenantId || ![ComputerStatus.INVITED, ...REGISTERED].includes(computer.status)) {
            throw Errors.NOT_FOUND("Computer not found");
        }
        return computer;
    }

    //-- the registration secret, sealed for the tenant key in the browser that added the computer (until it registers)
    async setComputerSecret(tenantId: string, id: string, secret: Envelope, tx?: ITransaction) {
        const computer = await this.requireComputer(tenantId, id, tx);
        if (computer.status !== ComputerStatus.INVITED) throw Errors.BAD_USER_INPUT("The computer is already registered");
        await this.db.use(Computer, tx).updateById(computer.id, clearable<Computer>({ keySecret: null }));
        await this.db.use(Computer, tx).updateById(computer.id, { keySecret: secret });
    }

    //-- a browser checked the key's proof and endorsed it: the key is pinned, and the secret is no longer needed. A pinned
    //-- key is never replaced (a new key means registering the computer again).
    async pinComputerKey(tenantId: string, id: string, endorsement: string, tx?: ITransaction) {
        const computer = await this.requireComputer(tenantId, id, tx);
        if (!computer.encryptionPublicKey) throw Errors.BAD_USER_INPUT("This computer has no key: register it again");
        if (computer.encryptionKeyEndorsement) return;
        const tenantKey = await this.tenantKey(tenantId, tx);
        const claim = { tenantFingerprint: tenantKey?.fingerprint ?? "", computerId: computer.id, encryptionPublicKey: computer.encryptionPublicKey };
        if (!tenantKey || !(await verifyComputerKeyEndorsement(tenantKey.signingPublicKey, claim, endorsement))) {
            throw Errors.BAD_USER_INPUT("The endorsement doesn't match the company key");
        }
        await this.db.use(Computer, tx).updateById(computer.id, clearable<Computer>({ encryptionKeyEndorsement: endorsement, keySecret: null }));
    }

    //-- An agent key the owner's browser made for the agent's computer. The first one stands (two browsers may race);
    //-- older keys of the agent on that computer are revoked.
    async createKey(tenantId: string, body: CreateAgentKeyBody, tx?: ITransaction) {
        const computer = await this.requireComputer(tenantId, body.computerId, tx);
        if (computer.agentId !== body.agentId || !REGISTERED.includes(computer.status)) throw Errors.BAD_USER_INPUT("That agent doesn't run on this computer");
        if (!computer.encryptionKeyEndorsement) throw Errors.BAD_USER_INPUT("The computer's key isn't pinned yet");
        const encryptionPublicKey = fromBase64Url(body.encryptionPublicKey);
        const signingPublicKey = fromBase64Url(body.signingPublicKey);
        if (encryptionPublicKey.length !== 32 || signingPublicKey.length !== 32) {
            throw Errors.BAD_USER_INPUT("Agent keys are raw X25519 and Ed25519 public keys");
        }
        const tenantKey = await this.tenantKey(tenantId, tx);
        const claim = await agentKeyClaim(tenantKey?.fingerprint ?? "", body);
        if (!tenantKey || !(await verifyAgentKeyEndorsement(tenantKey.signingPublicKey, claim, body.endorsement))) {
            throw Errors.BAD_USER_INPUT("The endorsement doesn't match the company key");
        }
        const active = await this.db.use(AgentKey, tx).getOne({ _eq: { computerId: computer.id, agentId: body.agentId, status: AgentKeyStatus.ACTIVE } });
        if (active) return;
        await this.revoke({ computerId: computer.id, agentId: body.agentId }, tx);
        await this.db.use(AgentKey, tx).createOne({
            tenantId,
            agentId: body.agentId,
            computerId: computer.id,
            keyId: await agentKeyId(encryptionPublicKey, signingPublicKey),
            encryptionPublicKey: body.encryptionPublicKey,
            signingPublicKey: body.signingPublicKey,
            status: AgentKeyStatus.ACTIVE,
            endorsement: body.endorsement,
            endorsedAt: Date.now(),
            sealedPrivate: body.sealedPrivate,
        });
    }

    //-- what fleet-host runs: the computer's agent and its key there
    async hostAgents(host: { computerId: string; tenantId: string }, tx?: ITransaction): Promise<HostAgent[]> {
        const computer = await this.db.use(Computer, tx).getById(host.computerId, { projection: ["agentId", "tenantId"] });
        if (!computer?.agentId || computer.tenantId !== host.tenantId) return [];
        const keys = await this.db.use(AgentKey, tx).getRecords(
            { _eq: { computerId: host.computerId, agentId: computer.agentId, status: AgentKeyStatus.ACTIVE } },
            { order: [{ createdAt: "desc" }], limit: 1 },
        );
        const key = keys[0];
        //-- the key the owner's browser made, sealed to this computer: fleet-host opens it and checks the endorsement
        return [
            {
                agentId: computer.agentId,
                ...(key && {
                    key: {
                        keyId: key.keyId,
                        status: key.status,
                        encryptionPublicKey: key.encryptionPublicKey,
                        signingPublicKey: key.signingPublicKey,
                        ...(key.endorsement && { endorsement: key.endorsement }),
                        ...(key.sealedPrivate && { sealedPrivate: key.sealedPrivate }),
                    },
                }),
            },
        ];
    }

    //-- the agent left the computer (take back, forced take back, deletion): its keys there stop being used
    async revoke(where: { computerId: string; agentId: string }, tx?: ITransaction) {
        await this.db
            .use(AgentKey, tx)
            .updateMany({ _and: [{ _eq: where }, { _in: { status: [AgentKeyStatus.PENDING, AgentKeyStatus.ACTIVE] } }] }, { status: AgentKeyStatus.REVOKED, revokedAt: Date.now() });
    }
}
