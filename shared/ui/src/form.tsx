import type { ReactNode } from "react";

//-- A form's inputs, locked while its request is in flight (base.css: "A request in flight"). The fieldset adds no box,
//-- so it wraps any layout; every input, select, textarea and button inside is disabled by the browser while busy.
export function Fields({ busy, children }: { busy: boolean; children: ReactNode }) {
    return (
        <fieldset className="af-fields" disabled={busy}>
            {children}
        </fieldset>
    );
}
