import { getText, Tlt } from "@clairejs/react";
import { useState } from "react";

import { type ConnectorInfo, ConnectorRequestKind, ConnectorRequestStatus, type PickedItem, type PickerSpec, SignInState } from "common";

import { askSecretary, openRequestOutput, QUICK_WAIT_MS, waitForRequest } from "../helpers/connector-sign-in";

const monoInput = { fontFamily: '"JetBrains Mono", monospace', fontSize: 13 } as const;

const readItems = (value: unknown): PickedItem[] | undefined => {
    if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items)) return undefined;
    return value.items.flatMap((item: unknown) =>
        item && typeof item === "object" && "id" in item && typeof item.id === "string" ? [{ id: item.id, name: "name" in item && typeof item.name === "string" && item.name ? item.name : item.id }] : [],
    );
};

//-- One picker of a connector (docs/connector-sign-in-plan.md §4): what a project picks from the source. The secretary
//-- lists the items through the shared sign-in; with its computer off, they are typed by hand.
export function ConnectorPicker({ connector, picker, secretaryId, picked, onChange }: { connector: ConnectorInfo; picker: PickerSpec; secretaryId?: string; picked: PickedItem[]; onChange: (picked: PickedItem[]) => void }) {
    const [listed, setListed] = useState<PickedItem[]>();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [typed, setTyped] = useState("");
    const signedIn = connector.signInState === SignInState.SIGNED_IN;
    const id = `pk-${picker.key}`;

    const load = async () => {
        if (!secretaryId || loading) return;
        setLoading(true);
        setError("");
        try {
            const created = await askSecretary(connector, secretaryId, ConnectorRequestKind.LIST, { pickerKey: picker.key });
            if (!created) return;
            const request = await waitForRequest(connector.id, created, QUICK_WAIT_MS);
            if (request.status === ConnectorRequestStatus.FAILED) return setError(request.error || getText(<Tlt id="projects.picker.failed" />));
            if (request.status !== ConnectorRequestStatus.DONE) return setError(getText(<Tlt id="projects.picker.offline" />));
            const items = readItems(await openRequestOutput(connector.ref, request, secretaryId).catch(() => undefined));
            if (items) setListed(items);
            else setError(getText(<Tlt id="projects.picker.failed" />));
        } finally {
            setLoading(false);
        }
    };

    const has = (item: PickedItem) => picked.some((pick) => pick.id === item.id);
    const toggle = (item: PickedItem, on: boolean) => onChange(on ? [...picked, item] : picked.filter((pick) => pick.id !== item.id));
    const add = () => {
        const value = typed.trim();
        if (!value) return;
        if (!has({ id: value, name: value })) onChange([...picked, { id: value, name: value }]);
        setTyped("");
    };
    //-- what was picked first, then the rest of the listing
    const shown = [...picked, ...(listed || []).filter((item) => !has(item))];

    return (
        <div role="group" aria-labelledby={`${id}-l`} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <span id={`${id}-l`} className="lbl"><Tlt id={`connectors.picker.${picker.key}`} /></span>
                <button className="btn ghost sm" type="button" onClick={load} disabled={!signedIn || !secretaryId || loading}>
                    <Tlt id={loading ? "projects.picker.loading" : "projects.picker.load"} />
                </button>
            </div>
            {!signedIn && <span className="help"><Tlt id="projects.picker.notSignedIn" /></span>}
            {signedIn && !secretaryId && <span className="help"><Tlt id="connectors.signIn.noSecretary" /></span>}
            {error && <span className="help" role="alert" style={{ color: "var(--danger)" }}>{error}</span>}
            {listed && !listed.length && <span className="help"><Tlt id="projects.picker.empty" /></span>}
            {shown.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" }}>
                    {shown.map((item) => (
                        <label key={item.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                            <input type="checkbox" checked={has(item)} onChange={(event) => toggle(item, event.target.checked)} style={{ accentColor: "var(--signal)" }} />
                            <span style={monoInput}>{item.name}</span>
                        </label>
                    ))}
                </div>
            )}
            <div style={{ display: "flex", gap: 8 }}>
                <input
                    className="fin"
                    id={id}
                    aria-label={getText(<Tlt id="projects.picker.typeLabel" />)}
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            event.preventDefault();
                            add();
                        }
                    }}
                    placeholder={getText(<Tlt id={`projects.picker.placeholder.${picker.key}`} />)}
                    autoComplete="off"
                    style={{ ...monoInput, flex: 1 }}
                />
                <button className="btn secondary sm" type="button" onClick={add} disabled={!typed.trim()}>
                    <Tlt id="projects.picker.add" />
                </button>
            </div>
        </div>
    );
}
