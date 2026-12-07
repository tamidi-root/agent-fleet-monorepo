import { createHash } from "node:crypto";

import { Register } from "@clairejs/core";
import { AbstractDbAdapter, type ITransaction } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";

import { AgentGitKey, type AgentGitKeyInfo, Role, type SetAgentGitKeyBody, type UpdateAgentGitKeyBody } from "common";

import { Errors } from "../utils/errors";
import { clearable } from "./project-service";

const REF = /^[A-Za-z0-9_-]{16,32}$/;
//-- an OpenSSH RSA public key line: the type, the base64 key, an optional comment
const PUBLIC_KEY = /^ssh-rsa [A-Za-z0-9+/]+={0,2}( [^\r\n]{0,256})?$/;

export const gitKeyInfo = (key: AgentGitKey): AgentGitKeyInfo => ({
    id: key.id,
    agentId: key.agentId,
    ref: key.ref,
    publicKey: key.publicKey,
    privateKey: key.privateKey,
    addedGithub: !!key.addedGithub,
    addedAzure: !!key.addedAzure,
    toRemove: !!key.toRemove,
    ...(key.previousPublicKey && { previousPublicKey: key.previousPublicKey }),
    createdAt: key.createdAt,
});

//-- An agent's one SSH key for git (docs/agent-git-access-plan.md §1): made and sealed in the tenant owner's browser, kept
//-- here for the agent's computers (a new computer gets the same key back through key sync). The platform never sees the
//-- private half in the clear.
@Register()
export class AgentGitKeyService extends AbstractService {
    constructor(protected readonly db: AbstractDbAdapter) {
        super(db);
    }

    async get(agentId: string, tx?: ITransaction) {
        return await this.db.use(AgentGitKey, tx).getOne({ _eq: { agentId } });
    }

    //-- what the agent's runtime gets: its own key, unless it is no longer to be used
    async forAgent(agentId: string) {
        const key = await this.get(agentId);
        return key && !key.toRemove ? gitKeyInfo(key) : null;
    }

    //-- changes whenever the runtime should fetch its key again (new readers included)
    async versionFor(agentId: string) {
        const key = await this.forAgent(agentId);
        if (!key) return undefined;
        const shape = [key.id, key.ref, key.addedGithub, key.addedAzure, key.privateKey.nonce, key.privateKey.wraps.length];
        return createHash("sha256").update(JSON.stringify(shape)).digest("base64url").slice(0, 16);
    }

    //-- made, or made again: one per agent, so the old one is replaced and its public half kept for the tenant owner to
    //-- remove from their accounts (until they say it is)
    async set(agent: { id: string; tenantId: string; role: Role }, body: SetAgentGitKeyBody, tx?: ITransaction) {
        //-- engineers push branches; a PM pushes a revert commit (docs/connector-sign-in-plan.md §6)
        if (agent.role !== Role.ENGINEER && agent.role !== Role.PROJECT_MANAGER) throw Errors.BAD_USER_INPUT("Engineers and PMs have a git key");
        if (!REF.test(body.ref)) throw Errors.BAD_USER_INPUT("A ref is 16–32 base64url characters");
        const publicKey = body.publicKey.trim();
        if (!PUBLIC_KEY.test(publicKey)) throw Errors.BAD_USER_INPUT("The public key is an OpenSSH ssh-rsa line");
        if (!body.privateKey || !Array.isArray(body.privateKey.wraps)) throw Errors.BAD_USER_INPUT("The private key comes sealed");
        const taken = await this.db.use(AgentGitKey, tx).getOne({ _eq: { ref: body.ref } }, { projection: ["id"] });
        if (taken) throw Errors.BAD_USER_INPUT("That ref is taken");
        const existing = await this.get(agent.id, tx);
        if (!existing) {
            return gitKeyInfo(await this.db.use(AgentGitKey, tx).createOne({ tenantId: agent.tenantId, agentId: agent.id, ref: body.ref, publicKey, privateKey: body.privateKey, addedGithub: false, addedAzure: false, toRemove: false }));
        }
        //-- the key it replaces, unless it was never added anywhere (then there is nothing to remove)
        const previous = existing.addedGithub || existing.addedAzure || existing.toRemove ? existing.publicKey : existing.previousPublicKey;
        //-- the orm merges nested objects key by key: clear the envelope first so it is replaced whole
        await this.db.use(AgentGitKey, tx).updateById(existing.id, clearable<AgentGitKey>({ privateKey: null }));
        await this.db.use(AgentGitKey, tx).updateById(
            existing.id,
            clearable<AgentGitKey>({ ref: body.ref, publicKey, privateKey: body.privateKey, addedGithub: false, addedAzure: false, toRemove: false, previousPublicKey: previous ?? null }),
        );
        return gitKeyInfo(await this.require(agent.id, tx));
    }

    async update(agentId: string, body: UpdateAgentGitKeyBody, tx?: ITransaction) {
        const key = await this.require(agentId, tx);
        await this.db.use(AgentGitKey, tx).updateById(
            key.id,
            clearable<AgentGitKey>({
                ...(body.addedGithub !== undefined && { addedGithub: body.addedGithub }),
                ...(body.addedAzure !== undefined && { addedAzure: body.addedAzure }),
                ...(body.previousRemoved && { previousPublicKey: null }),
            }),
        );
        return gitKeyInfo(await this.require(agentId, tx));
    }

    async remove(agentId: string, tx?: ITransaction) {
        const key = await this.require(agentId, tx);
        await this.db.use(AgentGitKey, tx).deleteById(key.id);
        return key;
    }

    private async require(agentId: string, tx?: ITransaction) {
        const key = await this.get(agentId, tx);
        if (!key) throw Errors.NOT_FOUND("The agent has no git key");
        return key;
    }
}
