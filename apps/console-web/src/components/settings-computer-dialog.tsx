import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Fields, Icon } from "ui";

import { type AddComputerResponse, AgentKeyApi, COMPUTER_NAME_PATTERN, CompanySettingsApi, contentContext } from "common";

import { config, isProduction } from "../config";
import { sealContent, unlockedKeys, unlockedTenantId } from "../helpers/keys";
import { notify } from "../helpers/notify";

type Os = "unix" | "windows";

interface Props {
    onClose: () => void;
    //-- the computer was created (waiting for registration): refresh the list
    onAdded: () => void;
}

const errorOf = (err: unknown) => {
    const data = (err as { response?: { data?: { name?: string; message?: string } } } | undefined)?.response?.data;
    return { name: data?.name, message: data?.message };
};

//-- the commands for one OS; --api only outside production. --tenant-key pins the company key on the computer: the
//-- fingerprint of the key this browser holds, so fleet-host refuses any other key the platform might serve. --secret
//-- is a one-time secret made here: fleet-host proves its own key with it, so this browser can trust that key and seal
//-- agent keys to it (design/encryption-plan.md §10). It reaches the computer through the owner, never the platform.
export const registerCommands = (os: Os, token: string, tenantKey: string, secret: string) => {
    const api = isProduction ? "" : ` --api ${config.API_URL}`;
    const register = `fleet-host register --token ${token} --tenant-key ${tenantKey} --secret ${secret}${api}`;
    return os === "windows" ? [`irm ${config.INSTALL_URL}/install.ps1 | iex`, register] : [`curl -fsSL ${config.INSTALL_URL}/install.sh | sudo sh`, `sudo ${register}`];
};

//-- Add computer: the name first (checked by the server), then the commands with the single-use token.
export function AddComputerDialog({ onClose, onAdded }: Props) {
    const [name, setName] = useState("");
    const [error, setError] = useState<string>();
    const [saving, setSaving] = useState(false);
    const [added, setAdded] = useState<AddComputerResponse>();
    const [secret, setSecret] = useState<string>();
    const [os, setOs] = useState<Os>(/windows/i.test(navigator.userAgent) ? "windows" : "unix");

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    const normalized = name.trim().toLowerCase();
    const valid = COMPUTER_NAME_PATTERN.test(normalized);

    const submit = async () => {
        if (!valid || saving) return;
        setSaving(true);
        setError(undefined);
        try {
            const result = await getAPI(CompanySettingsApi).addComputer({ name: normalized });
            if (result?.computer && result.token) {
                //-- kept here (in the command) and, sealed for the company key, on the platform until the key is pinned
                const made = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
                await getAPI(AgentKeyApi).setComputerSecret(result.computer.id, {
                    secret: await sealContent({ secret: made }, contentContext.computerSecret(unlockedTenantId(), result.computer.id)),
                });
                setSecret(made);
                setAdded(result);
                onAdded();
            } else {
                notify({ message: getText(<Tlt id="settings.computers.add.failed" />), kind: "error" });
            }
        } catch (err) {
            const { name: errorName, message } = errorOf(err);
            if (errorName === "COMPUTER_NAME_TAKEN" || errorName === "BAD_USER_INPUT") {
                setError(message);
            } else {
                notify({ message: message || errorName || getText(<Tlt id="settings.computers.add.failed" />), kind: "error" });
            }
        } finally {
            setSaving(false);
        }
    };

    const copy = async (command: string) => {
        await navigator.clipboard.writeText(command);
        notify({ message: getText(<Tlt id="settings.computers.add.copied" />), kind: "ok" });
    };

    const commands = added && secret ? registerCommands(os, added.token, unlockedKeys().id, secret) : [];

    return (
        <div className="overlay" onClick={(event) => event.target === event.currentTarget && onClose()}>
            <section role="dialog" aria-modal="true" aria-labelledby="ac-h" className="dialog" style={{ maxWidth: 640 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span className="lbl"><Tlt id="settings.computers.add.label" /></span>
                        <h2 id="ac-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                            {added ? <Tlt id="settings.computers.add.titleNamed" data={{ name: added.computer.name }} /> : <Tlt id="settings.computers.add.title" />}
                        </h2>
                    </div>
                    <button className="btn ghost" type="button" aria-label={getText(<Tlt id="settings.computers.add.close" />)} onClick={onClose} style={{ width: 32, padding: 0 }}>
                        <Icon name="close" size={16} />
                    </button>
                </div>

                {!added ? (
                    <form
                        style={{ display: "flex", flexDirection: "column", gap: 18 }}
                        onSubmit={(event) => {
                            event.preventDefault();
                            submit();
                        }}>
                        <Fields busy={saving}>
                        <div className="f">
                            <label className="lbl" htmlFor="ac-name"><Tlt id="settings.computers.add.name" /></label>
                            <input
                                className="in"
                                id="ac-name"
                                value={name}
                                onChange={(event) => {
                                    setName(event.target.value);
                                    setError(undefined);
                                }}
                                placeholder="home-server-1"
                                autoComplete="off"
                                spellCheck={false}
                                autoFocus
                                maxLength={26}
                                aria-invalid={!!error}
                                aria-describedby="ac-name-help"
                            />
                            <span id="ac-name-help" className="help" style={error ? { color: "var(--danger)" } : undefined}>
                                {error || <Tlt id="settings.computers.add.nameHelp" />}
                            </span>
                        </div>
                        </Fields>
                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                            <button className="btn ghost" type="button" onClick={onClose}><Tlt id="settings.computers.add.cancel" /></button>
                            <button className="btn primary" type="submit" disabled={!valid || saving} aria-busy={saving}><Tlt id="settings.computers.add.continue" /></button>
                        </div>
                    </form>
                ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                        <div role="tablist" aria-label={getText(<Tlt id="settings.computers.add.os" />)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            {(["unix", "windows"] as const).map((option) => (
                                <button key={option} className={`chip ${option === os ? "on" : ""}`} type="button" role="tab" aria-selected={option === os} onClick={() => setOs(option)}>
                                    <Tlt id={`settings.computers.add.os.${option}`} />
                                </button>
                            ))}
                        </div>
                        {commands.map((command, index) => (
                            <div key={command} className="f">
                                <span className="lbl"><Tlt id={index === 0 ? "settings.computers.add.step1" : "settings.computers.add.step2"} /></span>
                                <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                                    <pre className="code" style={{ flex: 1, minWidth: 0 }}>{command}</pre>
                                    <button className="btn ghost sm" type="button" onClick={() => copy(command)}><Tlt id="settings.computers.add.copy" /></button>
                                </div>
                            </div>
                        ))}
                        <p className="help">
                            <Tlt id={os === "windows" ? "settings.computers.add.noteWindows" : "settings.computers.add.note"} />
                        </p>
                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                            <button className="btn primary" type="button" onClick={onClose}><Tlt id="settings.computers.add.done" /></button>
                        </div>
                    </div>
                )}
            </section>
        </div>
    );
}
