import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import {
    ActivityObjectType,
    type AddComputerResponse,
    Agent,
    COMPUTER_NAME_PATTERN,
    Computer,
    ComputerEndReason,
    ComputerKind,
    ComputerStatus,
    FLEET_HOST_MIN_VERSION,
    HOST_OFFLINE_AFTER_MS,
    HOST_REMOVED_ACK_MESSAGE,
    HOST_SESSION_MESSAGE,
    HOST_SIGNATURE_WINDOW_MS,
    type HeartbeatBody,
    type HostSessionBody,
    type HostSessionResponse,
    type RegisterComputerBody,
    type RegisterComputerResponse,
    type RegisterPreviewResponse,
    REGISTRATION_TOKEN_TTL_MS,
    type SettingsComputer,
    type SignedHostBody,
    type Tenant,
    VISIBLE_COMPUTER_STATUSES,
    RealtimeEventType,
} from "common";

import { RealtimeEventService } from "./realtime/realtime-event-service";
import { config } from "../config/config";
import { compareVersions, hashToken, looksLikeRegistrationToken, newRegistrationToken, parsePublicKey, verifySignature } from "../helpers/host-crypto";
import { Errors } from "../utils/errors";
import { ActivityService } from "./activity-service";
import { AgentKeyService } from "./agent-key-service";
import { SessionService } from "./session-service";
import { SystemSettingService } from "./system-setting-service";

const DEFAULT_MAX_COMPUTERS = 10;
//-- unused invitations a company may have at once
export const MAX_INVITED_COMPUTERS = 5;
//-- what registration and sign-in show as the actor in the activity feed
const HOST_ACTOR = "fleet-host";

//-- Computer fields that can be cleared: the ORM unsets a field written as null.
type ComputerUpdate = { [K in keyof Computer]?: Computer[K] | null };

//-- registered computers: the ones that heartbeat, can be given to an agent and can be removed
const REGISTERED = [ComputerStatus.ONLINE, ComputerStatus.OFFLINE];

//-- what a DELETED record keeps is ids, dates, end reason and hardware facts; the rest is cleared
const cleared = (endReason: ComputerEndReason, now: number): ComputerUpdate => ({
    status: ComputerStatus.DELETED,
    endReason,
    deletedAt: now,
    active: null,
    name: null,
    publicKey: null,
    keySecret: null,
    encryptionPublicKey: null,
    encryptionKeyProof: null,
    encryptionKeyEndorsement: null,
    lastAuthTs: null,
    tokenHash: null,
    tokenLast4: null,
    tokenExpiresAt: null,
    agentId: null,
    createdBy: null,
    cpuPct: null,
    ramPct: null,
    diskUsedGb: null,
    lastSeenAt: null,
});

const isUniqueViolation = (error: unknown) => (error as { name?: string } | undefined)?.name === "QUERY_UNIQUE_CONSTRAINT";

//-- Computers (docs/computer-registration.md): the console side (add, cancel, remove, forget), the machine side
//-- (register, sign in, heartbeat, acknowledge removal) and the sweeper.
@Register()
export class ComputerService extends AbstractService {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly systemSettingService: SystemSettingService,
        private readonly activityService: ActivityService,
        private readonly sessionService: SessionService,
        private readonly agentKeyService: AgentKeyService,
        private readonly realtime: RealtimeEventService,
    ) {
        super(db);
    }

    //-- console ---------------------------------------------------------------------------------------------

    async getMaxComputers(tenant: Pick<Tenant, "maxComputers">) {
        if (tenant.maxComputers) {
            return tenant.maxComputers;
        }
        return (await this.systemSettingService.getSettings())?.MAX_COMPUTERS_PER_TENANT || DEFAULT_MAX_COMPUTERS;
    }

    //-- what the tenant sees: everything but DELETED
    async list(tenantId: string, tx?: ITransaction): Promise<SettingsComputer[]> {
        const computers = await this.db
            .use(Computer, tx)
            .getRecords({ _and: [{ _eq: { tenantId } }, { _in: { status: VISIBLE_COMPUTER_STATUSES } }] }, { order: [{ createdAt: "asc" }] });
        const agentIds = computers.map((computer) => computer.agentId).filter((id): id is string => !!id);
        const agents = agentIds.length ? await this.db.use(Agent, tx).getByIds(agentIds, { projection: ["id", "name"] }) : [];
        const nameOf = new Map(agents.map((agent) => [String(agent.id), agent.name]));

        return computers.map((computer) => this.toSettings(computer, computer.agentId ? nameOf.get(computer.agentId) : undefined));
    }

    toSettings(computer: Computer, agentName?: string): SettingsComputer {
        return {
            id: computer.id,
            name: computer.name || "",
            status: computer.status,
            os: computer.os,
            arch: computer.arch,
            cores: computer.cores,
            memoryGb: computer.memoryGb,
            fleetHostVersion: computer.fleetHostVersion,
            containerRuntime: computer.containerRuntime,
            agentId: computer.agentId,
            agentName,
            cpuPct: computer.cpuPct,
            ramPct: computer.ramPct,
            diskUsedGb: computer.diskUsedGb,
            diskTotalGb: computer.diskTotalGb,
            lastSeenAt: computer.lastSeenAt,
            tokenExpiresAt: computer.status === ComputerStatus.INVITED ? computer.tokenExpiresAt : undefined,
            removedAt: computer.removedAt,
            createdAt: computer.createdAt,
        };
    }

    //-- Add computer: the INVITED record and its single-use token, returned once. The unique index on
    //-- (tenantId, name) among active computers makes the name check atomic.
    async add(tenant: Tenant, user: { id: string; email?: string }, rawName: string, tx: ITransaction): Promise<AddComputerResponse> {
        const name = rawName.trim().toLowerCase();

        if (!COMPUTER_NAME_PATTERN.test(name)) {
            throw Errors.BAD_USER_INPUT("Use lowercase letters, digits and hyphens, up to 26 characters, starting and ending with a letter or digit");
        }

        //-- one at a time: operations in a MongoDB transaction must not run concurrently
        const maxComputers = await this.getMaxComputers(tenant);
        const active = await this.db.use(Computer, tx).count({ _and: [{ _eq: { tenantId: tenant.id } }, { _eq: { active: true } }] });
        const invited = await this.db.use(Computer, tx).count({ _eq: { tenantId: tenant.id, status: ComputerStatus.INVITED } });

        if (active >= maxComputers) {
            throw Errors.COMPUTER_LIMIT_REACHED(`Your company can have up to ${maxComputers} computers`);
        }

        if (invited >= MAX_INVITED_COMPUTERS) {
            throw Errors.COMPUTER_LIMIT_REACHED(`Up to ${MAX_INVITED_COMPUTERS} computers can wait for registration at once. Cancel one first.`);
        }

        const taken = () => Errors.COMPUTER_NAME_TAKEN(`${name} is already used by another computer`);
        if (await this.db.use(Computer, tx).getOne({ _and: [{ _eq: { tenantId: tenant.id, name } }, { _eq: { active: true } }] }, { projection: ["id"] })) {
            throw taken();
        }

        const token = newRegistrationToken();
        const expiresAt = Date.now() + REGISTRATION_TOKEN_TTL_MS;

        let computer: Computer;
        try {
            computer = await this.db.use(Computer, tx).createOne({
                tenantId: tenant.id,
                name,
                active: true,
                status: ComputerStatus.INVITED,
                createdBy: user.id,
                tokenHash: hashToken(token),
                tokenLast4: token.slice(-4),
                tokenExpiresAt: expiresAt,
            });
        } catch (error) {
            throw isUniqueViolation(error) ? taken() : error;
        }

        await this.activityService.log(
            { tenantId: tenant.id, verb: "added computer", object: name, objectType: ActivityObjectType.COMPUTER, objectId: computer.id, actor: user.email, actorUserId: user.id },
            tx,
        );

        return { computer: this.toSettings(computer), token, expiresAt };
    }

    private async requireVisible(tenantId: string, id: string, tx?: ITransaction) {
        const computer = await this.db
            .use(Computer, tx)
            .getById(id)
            .catch(() => undefined);
        if (!computer || computer.tenantId !== tenantId || computer.status === ComputerStatus.DELETED) {
            throw Errors.NOT_FOUND("Computer not found");
        }
        return computer;
    }

    //-- an invitation that was not used: the record ends, the name is free again
    async cancel(tenantId: string, user: { id: string; email?: string }, id: string, tx: ITransaction) {
        const computer = await this.requireVisible(tenantId, id, tx);
        const ended = await this.db
            .use(Computer, tx)
            .updateOne({ _eq: { id, tenantId, status: ComputerStatus.INVITED } }, cleared(ComputerEndReason.CANCELLED, Date.now()) as Partial<Computer>, ["id"]);

        if (!ended) {
            throw Errors.BAD_USER_INPUT("Only a computer waiting for registration can be cancelled");
        }

        await this.activityService.log(
            { tenantId, verb: "cancelled computer", object: computer.name, objectType: ActivityObjectType.COMPUTER, objectId: id, actor: user.email, actorUserId: user.id },
            tx,
        );
    }

    //-- Remove: refused while an agent uses the computer. Give and Remove are conditional updates on the same
    //-- record, so exactly one of them wins a race.
    async remove(tenantId: string, actor: { id?: string; email?: string }, id: string, tx?: ITransaction) {
        const computer = await this.requireVisible(tenantId, id, tx);

        if (computer.status === ComputerStatus.INVITED) {
            throw Errors.BAD_USER_INPUT("This computer is waiting for registration: cancel it instead");
        }
        if (computer.status === ComputerStatus.REMOVED) {
            return;
        }

        const inUse = async () => {
            const agent = computer.agentId ? await this.db.use(Agent, tx).getById(computer.agentId, { projection: ["name"] }) : undefined;
            return Errors.COMPUTER_IN_USE(`${agent?.name ?? "An agent"} is using this computer. Take it back first.`);
        };

        if (computer.agentId) {
            throw await inUse();
        }

        const removed = await this.db.use(Computer, tx).updateOne(
            { _and: [{ _eq: { id, tenantId, agentId: undefined } }, { _in: { status: REGISTERED } }] },
            { status: ComputerStatus.REMOVED, removedAt: Date.now(), active: null } as ComputerUpdate as Partial<Computer>,
            ["id"],
        );

        if (!removed) {
            throw await inUse();
        }

        await this.activityService.log(
            {
                tenantId,
                verb: "removed computer",
                object: computer.name,
                objectType: ActivityObjectType.COMPUTER,
                objectId: id,
                actor: actor.email ?? HOST_ACTOR,
                actorUserId: actor.id,
            },
            tx,
        );
    }

    //-- a removed computer whose machine never confirmed its cleanup (formatted, sold, gone)
    async forget(tenantId: string, user: { id: string; email?: string }, id: string, tx: ITransaction) {
        const computer = await this.requireVisible(tenantId, id, tx);
        const ended = await this.db
            .use(Computer, tx)
            .updateOne({ _eq: { id, tenantId, status: ComputerStatus.REMOVED } }, cleared(ComputerEndReason.FORGOTTEN, Date.now()) as Partial<Computer>, ["id"]);

        if (!ended) {
            throw Errors.BAD_USER_INPUT("Only a removed computer can be forgotten");
        }

        await this.activityService.log(
            { tenantId, verb: "forgot computer", object: computer.name, objectType: ActivityObjectType.COMPUTER, objectId: id, actor: user.email, actorUserId: user.id },
            tx,
        );
    }

    //-- machine ---------------------------------------------------------------------------------------------

    private async invitationOf(token: string) {
        if (!looksLikeRegistrationToken(token)) {
            return undefined;
        }
        const computer = await this.db.use(Computer).getOne({ _eq: { tokenHash: hashToken(token), status: ComputerStatus.INVITED } });
        return computer && (computer.tokenExpiresAt ?? 0) > Date.now() ? computer : undefined;
    }

    //-- the name the console chose, without using the token: fleet-host checks it locally first
    async preview(token: string): Promise<RegisterPreviewResponse> {
        const computer = await this.invitationOf(token);
        if (!computer?.name || !computer.tokenExpiresAt) {
            throw Errors.TOKEN_INVALID("This registration token is invalid or expired. Add the computer again in Settings → Computers.");
        }
        //-- the company key, so fleet-host checks it against --tenant-key before using the token
        const tenantKey = await this.agentKeyService.tenantKey(computer.tenantId);
        return { name: computer.name, computerId: computer.id, expiresAt: computer.tokenExpiresAt, ...(tenantKey && { tenantKey }) };
    }

    //-- Uses the token up and fills in the INVITED record in one conditional update: two machines with the
    //-- same token cannot both succeed.
    async register(body: RegisterComputerBody): Promise<RegisterComputerResponse> {
        const invalid = () => Errors.TOKEN_INVALID("This registration token is invalid or expired. Add the computer again in Settings → Computers.");

        if (!looksLikeRegistrationToken(body.token)) {
            throw invalid();
        }
        if (!parsePublicKey(body.publicKey)) {
            throw Errors.BAD_USER_INPUT("The public key must be an Ed25519 key (SPKI DER, base64)");
        }
        //-- the key agent keys are sealed to, with its proof (an HMAC with the secret from the registration command;
        //-- only the owner's browser can check it). Without it the computer can't run agents: register it again.
        if (body.encryptionPublicKey || body.encryptionKeyProof) {
            const raw = /^[A-Za-z0-9_-]{43}$/.test(body.encryptionPublicKey || "") && /^[A-Za-z0-9_-]{43}$/.test(body.encryptionKeyProof || "");
            if (!raw) throw Errors.BAD_USER_INPUT("The encryption key is a raw X25519 key with its proof (base64url)");
        }
        this.requireVersion(body.version);

        const now = Date.now();
        const update: ComputerUpdate = {
            status: ComputerStatus.ONLINE,
            kind: body.kind ?? ComputerKind.DOCKER,
            publicKey: body.publicKey,
            ...(body.encryptionPublicKey && body.encryptionKeyProof && { encryptionPublicKey: body.encryptionPublicKey, encryptionKeyProof: body.encryptionKeyProof }),
            fleetHostVersion: body.version,
            os: body.os,
            arch: body.arch,
            cores: body.cores,
            memoryGb: body.memoryGb,
            diskTotalGb: body.diskTotalGb,
            containerRuntime: body.containerRuntime,
            rootless: body.rootless,
            browser: body.browser,
            dockerInSandbox: body.dockerInSandbox,
            registeredAt: now,
            lastSeenAt: now,
            tokenHash: null,
            tokenLast4: null,
            tokenExpiresAt: null,
        };

        const computer = await this.db
            .use(Computer)
            .updateOne(
                { _and: [{ _eq: { tokenHash: hashToken(body.token), status: ComputerStatus.INVITED } }, { _gt: { tokenExpiresAt: now } }] },
                update as Partial<Computer>,
                ["id", "tenantId", "name"],
            );

        if (!computer) {
            throw invalid();
        }

        await this.activityService.log({
            tenantId: computer.tenantId,
            verb: "registered computer",
            object: computer.name,
            objectType: ActivityObjectType.COMPUTER,
            objectId: computer.id,
            actor: HOST_ACTOR,
        });
        //-- the console shows it, and pins its key (only the owner's browser can)
        await this.realtime.publish(computer.tenantId, RealtimeEventType.COMPUTERS);
        await this.realtime.publish(computer.tenantId, RealtimeEventType.KEY_SYNC);

        return { computerId: computer.id, name: computer.name || "" };
    }

    private requireVersion(version: string) {
        if (compareVersions(version, FLEET_HOST_MIN_VERSION) < 0) {
            throw Errors.FLEET_HOST_OUTDATED(
                `fleet-host ${version} is too old (minimum ${FLEET_HOST_MIN_VERSION}). Reinstall: curl -fsSL https://get.agents.tamidi.com/install.sh | sudo sh -s -- --force`,
            );
        }
    }

    //-- the computer behind a signed request; DELETED or unknown computers have no key left
    private async verifiedComputer(body: SignedHostBody, message: string) {
        const unknown = () => Errors.UNKNOWN_COMPUTER("This computer is not registered");
        const computer = await this.db
            .use(Computer)
            .getById(body.computerId)
            .catch(() => undefined);

        if (!computer?.publicKey || computer.status === ComputerStatus.DELETED || computer.status === ComputerStatus.INVITED) {
            throw unknown();
        }
        if (!Number.isFinite(body.ts) || Math.abs(Date.now() - body.ts) > HOST_SIGNATURE_WINDOW_MS) {
            throw Errors.ACCESS_DENIED("The signed time is too far from the server's clock. Check the machine's clock.");
        }
        if (!verifySignature(computer.publicKey, message, body.signature)) {
            throw unknown();
        }
        return computer;
    }

    //-- Sign-in with the computer key. The tenant comes from the computer record, never from the request.
    async signIn(body: HostSessionBody): Promise<HostSessionResponse> {
        const computer = await this.verifiedComputer(body, HOST_SESSION_MESSAGE(body.computerId, body.ts));
        this.requireVersion(body.version);

        if (computer.status === ComputerStatus.REMOVED) {
            return { removed: true };
        }

        //-- each signed timestamp works once
        const accepted = await this.db.use(Computer).updateOne(
            {
                _and: [
                    { _eq: { id: computer.id } },
                    { _in: { status: REGISTERED } },
                    { _or: [{ _eq: { lastAuthTs: undefined } }, { _lt: { lastAuthTs: body.ts } }] },
                ],
            },
            { lastAuthTs: body.ts, fleetHostVersion: body.version },
            ["id"],
        );

        if (!accepted) {
            const now = await this.db.use(Computer).getById(computer.id, { projection: ["status"] });
            if (now?.status === ComputerStatus.REMOVED) {
                return { removed: true };
            }
            throw Errors.ACCESS_DENIED("This signed request was already used");
        }

        const { token, expiresAt } = await this.sessionService.generateHostToken({ id: computer.id, tenantId: computer.tenantId });
        const tenantKey = await this.agentKeyService.tenantKey(computer.tenantId);
        return { removed: false, accessToken: token, expiresAt, ...(tenantKey && { tenantKey }) };
    }

    //-- metrics and liveness; never brings a REMOVED computer back to ONLINE
    async heartbeat(host: { computerId: string; tenantId: string }, body: HeartbeatBody) {
        const pct = (value?: number) => (value === undefined || !Number.isFinite(value) ? undefined : Math.min(100, Math.max(0, value)));
        //-- back from offline: the one heartbeat open consoles hear about (the others only refresh the figures)
        const cameBack = await this.db.use(Computer).updateOne({ _eq: { id: host.computerId, tenantId: host.tenantId, status: ComputerStatus.OFFLINE } }, { status: ComputerStatus.ONLINE }, ["id"]);
        if (cameBack) await this.realtime.publish(host.tenantId, RealtimeEventType.COMPUTERS);
        const updated = await this.db.use(Computer).updateOne(
            { _and: [{ _eq: { id: host.computerId, tenantId: host.tenantId } }, { _in: { status: REGISTERED } }] },
            {
                status: ComputerStatus.ONLINE,
                lastSeenAt: Date.now(),
                fleetHostVersion: body.version,
                cpuPct: pct(body.cpuPct),
                ramPct: pct(body.ramPct),
                ...(body.diskUsedGb !== undefined && Number.isFinite(body.diskUsedGb) && { diskUsedGb: Math.max(0, body.diskUsedGb) }),
            },
            ["id"],
        );

        if (updated) {
            return { removed: false, agents: await this.agentKeyService.hostAgents(host), ...(config.RUNTIME_IMAGE && { runtimeImage: config.RUNTIME_IMAGE }) };
        }

        const computer = await this.db
            .use(Computer)
            .getById(host.computerId, { projection: ["status", "tenantId"] })
            .catch(() => undefined);
        if (computer?.tenantId === host.tenantId && computer.status === ComputerStatus.REMOVED) {
            return { removed: true };
        }
        throw Errors.UNKNOWN_COMPUTER("This computer is not registered");
    }

    //-- the machine confirms it is cleaning up: REMOVED → DELETED. Idempotent while REMOVED.
    async acknowledgeRemoval(body: SignedHostBody) {
        const computer = await this.verifiedComputer(body, HOST_REMOVED_ACK_MESSAGE(body.computerId, body.ts));

        if (computer.status !== ComputerStatus.REMOVED) {
            throw Errors.BAD_USER_INPUT("This computer has not been removed");
        }

        const now = Date.now();
        const ended = await this.db
            .use(Computer)
            .updateOne({ _eq: { id: computer.id, status: ComputerStatus.REMOVED } }, { ...cleared(ComputerEndReason.REMOVED, now), cleanupAckAt: now } as Partial<Computer>, ["id"]);

        if (ended) {
            await this.realtime.publish(computer.tenantId, RealtimeEventType.COMPUTERS);
            await this.activityService.log({
                tenantId: computer.tenantId,
                verb: "cleaned up computer",
                object: computer.name,
                objectType: ActivityObjectType.COMPUTER,
                objectId: computer.id,
                actor: HOST_ACTOR,
            });
        }
    }

    //-- `fleet-host unregister` on the machine: the same rule as Remove in the console
    async unregister(host: { computerId: string; tenantId: string }) {
        await this.remove(host.tenantId, {}, host.computerId);
        await this.realtime.publish(host.tenantId, RealtimeEventType.COMPUTERS);
    }

    //-- assignment (one agent per computer) --------------------------------------------------------------------

    //-- claims a free, online computer for an agent; undefined when someone else got it first
    async claim(tenantId: string, computerId: string, agentId: string, tx?: ITransaction) {
        return await this.db
            .use(Computer, tx)
            .updateOne({ _eq: { id: computerId, tenantId, status: ComputerStatus.ONLINE, agentId: undefined } }, { agentId }, ["id"]);
    }

    //-- the agent's keys on this computer are revoked with it: writers stop wrapping to them, fleet-host deletes them
    async release(computerId: string, agentId: string, tx?: ITransaction) {
        await this.db.use(Computer, tx).updateOne({ _eq: { id: computerId, agentId } }, { agentId: null } as ComputerUpdate as Partial<Computer>);
        await this.agentKeyService.revoke({ computerId, agentId }, tx);
    }

    //-- sweeper -----------------------------------------------------------------------------------------------

    async sweep(now = Date.now()) {
        //-- silent computers go OFFLINE
        const silent = { _and: [{ _eq: { status: ComputerStatus.ONLINE } }, { _lt: { lastSeenAt: now - HOST_OFFLINE_AFTER_MS } }] };
        const going = await this.db.use(Computer).getRecords(silent, { projection: ["tenantId"] });
        await this.db.use(Computer).updateMany(silent, { status: ComputerStatus.OFFLINE });
        const changed = new Set(going.map((computer) => computer.tenantId));

        //-- invitations past their expiry end
        const expired = await this.db
            .use(Computer)
            .getRecords({ _and: [{ _eq: { status: ComputerStatus.INVITED } }, { _lt: { tokenExpiresAt: now } }] }, { projection: ["id", "tenantId", "name"] });

        for (const computer of expired) {
            const ended = await this.db
                .use(Computer)
                .updateOne({ _eq: { id: computer.id, status: ComputerStatus.INVITED } }, cleared(ComputerEndReason.EXPIRED, now) as Partial<Computer>, ["id"]);
            if (ended) {
                await this.activityService.log({
                    tenantId: computer.tenantId,
                    verb: "registration expired",
                    object: computer.name,
                    objectType: ActivityObjectType.COMPUTER,
                    objectId: computer.id,
                });
                changed.add(computer.tenantId);
            }
        }
        for (const tenantId of changed) await this.realtime.publish(tenantId, RealtimeEventType.COMPUTERS);

        return { expired: expired.length };
    }
}
