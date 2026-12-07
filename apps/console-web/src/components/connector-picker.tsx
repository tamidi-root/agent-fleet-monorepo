import { getText, Tlt } from "@clairejs/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "ui";

import { type ConnectorInfo, ConnectorRequestKind, ConnectorRequestStatus, type PickedItem, type PickerSpec, SignInState } from "common";

import { askSecretary, openRequestOutput, QUICK_WAIT_MS, waitForRequest } from "../helpers/connector-sign-in";
import { Loading } from "./loading";

import "./connector-picker.css";

const monoInput = { fontFamily: '"JetBrains Mono", monospace', fontSize: 13 } as const;

const readItems = (value: unknown): PickedItem[] | undefined => {
    if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items)) return undefined;
    return value.items.flatMap((item: unknown) =>
        item && typeof item === "object" && "id" in item && typeof item.id === "string" ? [{ id: item.id, name: "name" in item && typeof item.name === "string" && item.name ? item.name : item.id }] : [],
    );
};

//-- One picker of a connector (docs/connector-sign-in-plan.md §4): what a project picks from the source. The secretary
//-- lists the items through the shared sign-in as soon as the picker shows; only listed items can be picked.
export function ConnectorPicker({ connector, picker, secretaryId, picked, onChange }: { connector: ConnectorInfo; picker: PickerSpec; secretaryId?: string; picked: PickedItem[]; onChange: (picked: PickedItem[]) => void }) {
    const [listed, setListed] = useState<PickedItem[]>();
    const [error, setError] = useState("");
    const [search, setSearch] = useState("");
    const signedIn = connector.signInState === SignInState.SIGNED_IN;
    const id = `pk-${picker.key}`;
    const live = useRef(true);

    //-- the secretary's list, or what went wrong
    const fetchList = useCallback(async (keeper: string): Promise<{ items: PickedItem[] } | { error: string }> => {
        const failed = { error: getText(<Tlt id="projects.picker.failed" />) };
        try {
            const created = await askSecretary(connector, keeper, ConnectorRequestKind.LIST, { pickerKey: picker.key });
            if (!created) return failed;
            const request = await waitForRequest(connector.id, created, QUICK_WAIT_MS);
            if (request.status === ConnectorRequestStatus.FAILED) return { error: request.error || failed.error };
            if (request.status !== ConnectorRequestStatus.DONE) return { error: getText(<Tlt id="projects.picker.offline" />) };
            const items = readItems(await openRequestOutput(connector.ref, request, keeper).catch(() => undefined));
            return items ? { items } : failed;
        } catch {
            return failed;
        }
    }, [connector, picker.key]);

    const take = (result: { items: PickedItem[] } | { error: string }) => {
        if (!live.current) return;
        if ("items" in result) setListed(result.items);
        else setError(result.error);
    };

    useEffect(() => {
        live.current = true;
        if (signedIn && secretaryId) void fetchList(secretaryId).then(take);
        return () => {
            live.current = false;
        };
    }, [signedIn, secretaryId, fetchList]);

    const retry = async () => {
        if (!secretaryId) return;
        setError("");
        take(await fetchList(secretaryId));
    };

    const has = (item: PickedItem) => picked.some((pick) => pick.id === item.id);
    const toggle = (item: PickedItem, on: boolean) => onChange(on ? [...picked, item] : picked.filter((pick) => pick.id !== item.id));
    const query = search.trim().toLowerCase();
    const shown = (listed || []).filter((item) => !query || item.name.toLowerCase().includes(query));

    return (
        <div role="group" aria-labelledby={`${id}-l`} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span id={`${id}-l`} className="lbl"><Tlt id={`connectors.picker.${picker.key}`} /></span>
            {picked.length > 0 && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {picked.map((item) => (
                        <span key={item.id} className="chip on" style={{ gap: 6, cursor: "default" }}>
                            {item.name}
                            <button type="button" className="picker-remove" aria-label={getText(<Tlt id="projects.picker.remove" data={{ name: item.name }} />)} onClick={() => toggle(item, false)}>
                                <Icon name="close" size={12} />
                            </button>
                        </span>
                    ))}
                </div>
            )}
            {!signedIn ? (
                <span className="help"><Tlt id="projects.picker.notSignedIn" /></span>
            ) : !secretaryId ? (
                <span className="help"><Tlt id="connectors.signIn.noSecretary" /></span>
            ) : error ? (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <span className="help" role="alert" style={{ color: "var(--danger)" }}>{error}</span>
                    <button className="btn secondary" type="button" onClick={retry}><Tlt id="projects.picker.retry" /></button>
                </div>
            ) : !listed ? (
                <div style={{ display: "flex", alignItems: "center", gap: 10 }} role="status">
                    <Loading size="sm" bare />
                    <span className="help"><Tlt id="projects.picker.loading" /></span>
                </div>
            ) : !listed.length ? (
                <span className="help"><Tlt id="projects.picker.empty" /></span>
            ) : (
                <div className="picker-box">
                    <input
                        className="fin"
                        id={id}
                        type="search"
                        aria-label={getText(<Tlt id="projects.picker.search" />)}
                        placeholder={getText(<Tlt id="projects.picker.search" />)}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        autoComplete="off"
                        style={{ ...monoInput, border: 0, borderBottom: "1px solid var(--line-100)", borderRadius: 0 }}
                    />
                    <div className="picker-list">
                        {shown.map((item) => (
                            <label key={item.id} className="picker-row">
                                <input type="checkbox" checked={has(item)} onChange={(event) => toggle(item, event.target.checked)} style={{ accentColor: "var(--signal)" }} />
                                <span style={monoInput}>{item.name}</span>
                            </label>
                        ))}
                        {!shown.length && <span className="help" style={{ padding: "8px 12px" }}><Tlt id="projects.picker.noMatch" /></span>}
                    </div>
                </div>
            )}
        </div>
    );
}
