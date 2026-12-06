import { AbstractModel, Column, DataType, FK, Index, Model } from "@clairejs/core";

import type { Envelope } from "../crypto/envelope";
import { Agent } from "./agent";
import { Tenant } from "./tenant";

//-- An agent's one SSH key for git (docs/agent-git-access-plan.md §1): made in the tenant owner's browser, the public half
//-- added by the tenant owner to their own GitHub / Azure DevOps account, the private half sealed for the tenant key and
//-- this agent. Git only: it can't call a host's API. The key is the agent's, not its computer's.
@Model()
@Index([["tenantId", 1]])
@Index([["agentId", 1]], { unique: true })
@Index([["ref", 1]], { unique: true })
export class AgentGitKey extends AbstractModel {
    @Column({ isRequired: true, ...FK({ model: Tenant }) })
    tenantId!: string;

    @Column({ isRequired: true, ...FK({ model: Agent }) })
    agentId!: string;

    @Column({ description: "Random id chosen in the browser; the private key's context is bound to it", isRequired: true, textLength: 32 })
    ref!: string;

    @Column({ description: "The public half, an OpenSSH line (ssh-rsa …), in the clear", isRequired: true, textLength: 2048 })
    publicKey!: string;

    @Column({ description: "The private half (AgentGitKeySecret), sealed; context contentContext.agentGitKey", isRequired: true, dataType: DataType.OBJECT })
    privateKey!: Envelope;

    @Column({ description: "The tenant owner says it is added to their GitHub account" })
    addedGithub?: boolean;

    @Column({ description: "The tenant owner says it is added to their Azure DevOps account" })
    addedAzure?: boolean;

    @Column({ description: "The public half of the key this one replaced: for the tenant owner to remove from their accounts", textLength: 2048 })
    previousPublicKey?: string;

    @Column({ description: "To remove from the tenant owner's accounts (replaced, or the agent left); no longer used" })
    toRemove?: boolean;
}
