import { Data, DataType, ElementDto, Field } from "@clairejs/core";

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

//-- a PM's own identity on a code host connector, set by the tenant owner
@Data()
export class SetAgentIdentityBody {
    @Field({ description: "GithubAppIdentity or AzureServicePrincipalIdentity, sealed in the browser under contentContext.agentIdentity(tenant, agent, connectorRef)", isRequired: true, ...ElementDto(Envelope) })
    identity!: Envelope;
}

@Data()
export class AgentIdentityParam {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    connectorId!: string;
}

//-- an agent's identities on the company's connectors, on its page
@Data()
export class AgentIdentityInfo {
    @Field({ isRequired: true })
    connectorId!: string;

    @Field({ isRequired: true })
    connectorRef!: string;

    @Field({ description: "Sealed; context contentContext.agentIdentity(tenant, agent, connectorRef)", isRequired: true, ...ElementDto(Envelope) })
    identity!: Envelope;
}

@Data()
export class AgentIdentityListResponse {
    @Field({ isRequired: true, ...ElementDto(AgentIdentityInfo), vectorProps: { elementDataType: DataType.OBJECT } })
    identities!: AgentIdentityInfo[];
}
