import { Tlt } from "@clairejs/react";
import { useEffect, useRef } from "react";
import { Icon } from "ui";

import { mountGoogleButton } from "../helpers/google";
import { notify } from "../helpers/notify";

//-- The design's primary "Continue with Google" button with Google's own button laid over it.
export function GoogleButton({ onCredential, busy }: { onCredential: (credential: string) => void; busy?: boolean }) {
    const overlay = useRef<HTMLDivElement>(null);
    const callback = useRef(onCredential);
    callback.current = onCredential;

    useEffect(() => {
        if (overlay.current) {
            mountGoogleButton(overlay.current, (credential) => callback.current(credential)).catch((err) =>
                notify({ message: err.message, kind: "error" }),
            );
        }
    }, []);

    return (
        <div style={{ position: "relative" }}>
            <button className="btn primary" type="button" tabIndex={-1} aria-hidden="true" disabled={busy} aria-busy={busy}>
                <Icon name="arrow" strokeWidth={2} />
                <Tlt id={busy ? "login.signingIn" : "login.google"} />
            </button>
            <div
                ref={overlay}
                aria-label="Continue with Google"
                style={{ position: "absolute", inset: 0, opacity: 0.01, overflow: "hidden", display: busy ? "none" : "flex", alignItems: "stretch" }}
            />
        </div>
    );
}
