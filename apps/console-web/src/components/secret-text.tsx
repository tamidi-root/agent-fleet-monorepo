import { getText, Tlt } from "@clairejs/react";
import { Fragment, type ReactNode, useState } from "react";

import { SECRET_DOTS, splitSecrets } from "../helpers/secret-marks";

//-- A marked secret in a chat message, masked until the tenant owner clicks it (and masked again on a second click).
export function SecretChip({ value, name }: { value: string; name?: string }) {
    const [shown, setShown] = useState(false);
    const label = getText(<Tlt id={shown ? "team.chat.secretHide" : "team.chat.secretShow"} data={{ name: name || "" }} />);
    return (
        <button
            type="button"
            className="mono"
            aria-pressed={shown}
            aria-label={label}
            title={label}
            onClick={() => setShown(!shown)}
            data-testid="chat-secret"
            style={{ display: "inline", padding: "0 6px", margin: 0, border: "1px dashed var(--line-200)", borderRadius: 3, background: "var(--bg-200)", color: "var(--ink)", fontSize: 12, cursor: "pointer", whiteSpace: "pre-wrap", overflowWrap: "anywhere", textAlign: "left", verticalAlign: "baseline" }}>
            {name && <span style={{ color: "var(--ink-muted)" }}>{name}: </span>}
            {shown ? value : SECRET_DOTS}
        </button>
    );
}

//-- text with its marked secrets as chips; `plain` renders the text between them (default: as it is)
export function SecretText({ text, plain = (part) => part }: { text: string; plain?: (part: string) => ReactNode }) {
    return (
        <>
            {splitSecrets(text).map((part, index) => ("text" in part ? <Fragment key={index}>{plain(part.text)}</Fragment> : <SecretChip key={index} value={part.secret} name={part.name} />))}
        </>
    );
}
