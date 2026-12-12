//-- Secrets marked in a chat message (design/project-secrets-plan.md, "Secrets in messages"): [[value]], [[NAME: value]],
//-- ||value|| and a ```secret fenced block. The console shows them masked; the agent's runtime keeps them
//-- (agent-runtime secret_patterns.py, the same marks).

export type SecretPart = { text: string } | { secret: string; name?: string };

const MARKS = /```secret[ \t]*\r?\n([\s\S]*?)\r?\n?```|\[\[(?:([A-Z][A-Z0-9_]{0,63}):[ \t]*)?(\S(?:[^\n\]]|\](?!\]))*?)\]\]|\|\|(\S(?:[^|\n]*\S)?)\|\|/g;

export const splitSecrets = (text: string): SecretPart[] => {
    const parts: SecretPart[] = [];
    let at = 0;
    for (const match of text.matchAll(MARKS)) {
        const value = (match[1] ?? match[3] ?? match[4] ?? "").trim();
        if (!value) continue;
        if (match.index > at) parts.push({ text: text.slice(at, match.index) });
        parts.push({ secret: value, ...(match[2] && { name: match[2] }) });
        at = match.index + match[0].length;
    }
    if (at < text.length) parts.push({ text: text.slice(at) });
    return parts;
};

export const SECRET_DOTS = "••••••";

//-- for a one-line excerpt (a reply quote): the marked values dotted out
export const maskSecrets = (text: string) =>
    splitSecrets(text)
        .map((part) => ("text" in part ? part.text : part.name ? `${part.name}: ${SECRET_DOTS}` : SECRET_DOTS))
        .join("");
