import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Icon } from "ui";

import { type FocusReadiness } from "common";

import "./shell-dialogs.css";

//-- The side panel footer's dialogs (design/focus-mode-plan.md §1).

function Dialog({ labelledBy, onClose, children }: { labelledBy: string; onClose: () => void; children: ReactNode }) {
    const box = useRef<HTMLElement>(null);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        //-- keyboard focus moves into the dialog (its first button)
        box.current?.querySelector<HTMLElement>("button, a")?.focus();
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    return (
        <div className="shell-dlg" onClick={(event) => event.target === event.currentTarget && onClose()}>
            <section ref={box} role="dialog" aria-modal="true" aria-labelledby={labelledBy} className="dialog">
                {children}
            </section>
        </div>
    );
}

export function SignOutDialog({ company, onClose, onSignOut }: { company: string; onClose: () => void; onSignOut: () => Promise<void> }) {
    const [busy, setBusy] = useState(false);
    const signOut = async () => {
        if (busy) return;
        setBusy(true);
        try {
            await onSignOut();
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog labelledBy="so-h" onClose={onClose}>
            <h2 id="so-h"><Tlt id="focus.signOut.title" data={{ company }} /></h2>
            <p><Tlt id="focus.signOut.body" /></p>
            <div className="acts">
                <button className="btn secondary" type="button" onClick={onClose}><Tlt id="focus.signOut.cancel" /></button>
                <button className="btn danger" type="button" disabled={busy} aria-busy={busy} onClick={() => void signOut()}><Tlt id="focus.signOut.confirm" /></button>
            </div>
        </Dialog>
    );
}

const STEPS: { key: keyof Omit<FocusReadiness, "ready">; path: string }[] = [
    { key: "secretary", path: "/team/hire-secretary" },
    { key: "projectManager", path: "/team/hire" },
    { key: "project", path: "/projects/new" },
    { key: "equipped", path: "/computers" },
    { key: "aiProviders", path: "/company/settings?sec=ai" },
    { key: "memory", path: "/company/settings?sec=memory" },
];

export function FocusLockedDialog({ focus, onClose }: { focus: FocusReadiness; onClose: () => void }) {
    const navigator = useNavigator();

    return (
        <Dialog labelledBy="fl-h" onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="focus.locked.label" /></span>
                <h2 id="fl-h"><Tlt id="focus.locked.title" /></h2>
            </div>
            <p><Tlt id="focus.locked.body" /></p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <span className="lbl"><Tlt id="focus.locked.how" /></span>
                <ol className="steps">
                    {STEPS.map((step) => (
                        <li key={step.key} className={focus[step.key] ? "ok" : undefined}>
                            <span className="mark" role="img" aria-label={getText(<Tlt id={focus[step.key] ? "focus.locked.done" : "focus.locked.todo"} />)}>
                                {focus[step.key] && <Icon name="check" size={12} />}
                            </span>
                            <span className="txt"><Tlt id={`focus.locked.step.${step.key}`} /></span>
                            {!focus[step.key] && (
                                <a
                                    href={step.path}
                                    aria-label={getText(<Tlt id={`focus.locked.step.${step.key}`} />)}
                                    onClick={(event) => {
                                        event.preventDefault();
                                        onClose();
                                        navigator.navigate(step.path);
                                    }}>
                                    <Icon name="arrow" size={14} />
                                </a>
                            )}
                        </li>
                    ))}
                </ol>
            </div>
            <div className="acts">
                <button className="btn primary" type="button" onClick={onClose}><Tlt id="focus.locked.close" /></button>
            </div>
        </Dialog>
    );
}
