import { Data, ElementDto, Field } from "@clairejs/core";

import { Envelope } from "../crypto/envelope";

//-- An agent's one SSH key for git (docs/agent-git-access-plan.md §1), on its page (console) and for its runtime.

@Data()
export class AgentGitKeyInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    agentId!: string;

    @Field({ isRequired: true })
    ref!: string;

    @Field({ description: "OpenSSH public key line (ssh-rsa …)", isRequired: true })
    publicKey!: string;

    @Field({ description: "AgentGitKeySecret, sealed; context contentContext.agentGitKey(tenant, agent, ref)", isRequired: true, ...ElementDto(Envelope) })
    privateKey!: Envelope;

    @Field({ description: "The tenant owner added it to their GitHub account", isRequired: true })
    addedGithub!: boolean;

    @Field({ description: "The tenant owner added it to their Azure DevOps account", isRequired: true })
    addedAzure!: boolean;

    @Field({ description: "No longer used (the agent was deactivated): the tenant owner removes it from their accounts", isRequired: true })
    toRemove!: boolean;

    @Field({ description: "The public half of the key this one replaced, until the tenant owner says it is removed from their accounts" })
    previousPublicKey?: string;

    @Field({ isRequired: true, isTimestamp: true })
    createdAt!: number;
}

@Data()
export class AgentGitKeyResponse {
    @Field({ description: "null: the agent has no key (or none it may use)", ...ElementDto(AgentGitKeyInfo) })
    key!: AgentGitKeyInfo | null;
}

//-- made (or made again) in the tenant owner's browser: replaces the agent's key, the old public half kept to remove
@Data()
export class SetAgentGitKeyBody {
    @Field({ description: "Random id, 16–32 base64url characters, chosen before sealing", isRequired: true, textLength: 32 })
    ref!: string;

    @Field({ description: "OpenSSH public key line (ssh-rsa …)", isRequired: true, textLength: 2048 })
    publicKey!: string;

    @Field({ description: "AgentGitKeySecret, sealed in the browser under contentContext.agentGitKey(tenant, agent, ref)", isRequired: true, ...ElementDto(Envelope) })
    privateKey!: Envelope;
}

//-- the tenant owner's word on where the key is added; and that the replaced key is removed from their accounts
@Data()
export class UpdateAgentGitKeyBody {
    @Field({})
    addedGithub?: boolean;

    @Field({})
    addedAzure?: boolean;

    @Field({ description: "true: the previous key is removed from the tenant owner's accounts (previousPublicKey is cleared)" })
    previousRemoved?: boolean;
}
