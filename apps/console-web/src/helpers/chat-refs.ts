import type { ChatRef } from "common";

//-- the refs of an opened message, as far as they have the right shape (anything else isn't shown)
export const readRefs = (value: unknown): ChatRef[] =>
    (Array.isArray(value) ? value : []).flatMap((ref: Partial<ChatRef> | null): ChatRef[] => {
        if (ref?.kind === "task" && typeof ref.id === "string")
            return [{ kind: "task", id: ref.id, ...(typeof ref.summary === "string" && { summary: ref.summary }), ...(ref.review === "REOPEN" && { review: "REOPEN" as const }) }];
        if (ref?.kind === "reply_message" && typeof ref.id === "string" && typeof ref.text === "string") return [{ kind: "reply_message", id: ref.id, text: ref.text, fromAgent: ref.fromAgent === true }];
        return [];
    });
