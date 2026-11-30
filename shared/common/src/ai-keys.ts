import { AiProviderType } from "./models/ai-provider";

//-- AI provider keys are secret cards (design/encryption-plan.md §3): the owner's browser checks the key, keeps a mask
//-- for display and seals the key itself to the tenant key and the company's agents. The platform sees the mask only.

//-- keys of each provider start like this; catches a key pasted into the wrong provider
export const AI_KEY_PREFIX: Partial<Record<AiProviderType, string>> = {
    [AiProviderType.ANTHROPIC]: "sk-ant-",
    [AiProviderType.OPENAI]: "sk-",
    [AiProviderType.GEMINI]: "AIza",
};

export const maskAiKey = (key: string) => `${key.match(/^(sk-ant-|sk-|AIza)/)?.[0] ?? ""}…${key.slice(-4)}`;

//-- what a stored mask may look like: a known prefix or none, then the last four characters
export const AI_KEY_MASK_PATTERN = /^(sk-ant-|sk-|AIza)?…[^\s…]{4}$/;

//-- why a key can't be used, or undefined
export const aiKeyProblem = (type: AiProviderType, key: string): "format" | "prefix" | undefined => {
    if (/\s/.test(key) || key.length < 8) return "format";
    const prefix = AI_KEY_PREFIX[type];
    return prefix && !key.startsWith(prefix) ? "prefix" : undefined;
};

//-- the plaintext of an AI key's secret card
export interface AiKeyCard {
    key: string;
}
