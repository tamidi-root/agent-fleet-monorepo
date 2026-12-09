import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, useState } from "react";
import { Fields } from "ui";

import {
    AdminBillingApi,
    type AdminBillingSetup,
    type AdminVatInvoiceTemplate,
    type LinkedBankAccount,
    PayoutAccountLinkStatus,
    VatInvoiceConfigStatus,
    VatInvoiceMode,
    VatInvoiceProvider,
} from "common";

import { notify } from "../helpers/notify";
import { AdminDialog, ConfirmDialog, PanelEdit } from "./admin-ui";

//-- System settings, Billing tab, below the invoicing fields (as in myshop v2's admin): the bank account tenants
//-- pay into, linked with SePay through the Tamidi payment service, and the e-invoice provider account.

const small = { height: 28, padding: "0 8px", fontSize: 12 } as const;

const STATUS_CLASS: Record<string, string> = {
    [PayoutAccountLinkStatus.LINKED]: "ok",
    [PayoutAccountLinkStatus.LINKING]: "act",
    [PayoutAccountLinkStatus.UNLINKED]: "idle",
    [VatInvoiceConfigStatus.ACTIVE]: "ok",
    [VatInvoiceConfigStatus.INVALID_CREDENTIALS]: "act",
    [VatInvoiceConfigStatus.DISABLED]: "idle",
};

const Badge = ({ status, group }: { status: string; group: "payout" | "einvoice" }) => (
    <span className={`b ${STATUS_CLASS[status] || "idle"}`}>
        <span className="d" />
        <Tlt id={`admin.billing.${group}.status.${status}`} />
    </span>
);

const templateKey = (template: Pick<AdminVatInvoiceTemplate, "invTemplateNo" | "invSeries">) => `${template.invTemplateNo}|${template.invSeries}`;
//-- the series (then the number) tells templates apart; VIN-CA gives several the same name
const templateText = (template: AdminVatInvoiceTemplate) => [`${template.invSeries} · ${template.invTemplateNo}`, template.label].filter(Boolean).join(" — ");

type Draft = { provider: VatInvoiceProvider; taxCode: string; username: string; password: string; template: string; mode: VatInvoiceMode };

export function BillingSetup() {
    const navigator = useNavigator();
    const [setup, setSetup] = useState<AdminBillingSetup>();
    //-- the request in flight, so only the button that sent it spins
    const [running, setRunning] = useState<string>();
    //-- link dialog: the number is checked against links the payment service already holds
    const [linking, setLinking] = useState(false);
    const [number, setNumber] = useState("");
    const [matches, setMatches] = useState<LinkedBankAccount[]>();
    const [unlinking, setUnlinking] = useState(false);
    const [draft, setDraft] = useState<Draft>();
    const [templates, setTemplates] = useState<AdminVatInvoiceTemplate[]>([]);
    const [disabling, setDisabling] = useState(false);

    useEffect(() => {
        (async () => setSetup(await getAPI(AdminBillingApi).getSetup()))();

        //-- back from SePay's page, through the API's callback
        const { payout, message } = navigator.getQueries();
        if (typeof payout === "string" && payout) {
            const ok = payout === PayoutAccountLinkStatus.LINKED || payout === PayoutAccountLinkStatus.UNLINKED;
            notify({
                message: getText(<Tlt id={`admin.billing.payout.returned.${ok ? payout : "failed"}`} data={{ message: typeof message === "string" ? message : "" }} />),
                kind: ok ? "ok" : "error",
            });
            navigator.navigate("/settings?tab=billing", { replace: true });
        }
    }, []);

    const busy = !!running;
    const run = async <T,>(key: string, action: () => Promise<T | undefined>) => {
        if (running) return;
        setRunning(key);
        try {
            return await action();
        } finally {
            setRunning(undefined);
        }
    };

    if (!setup) {
        return null;
    }

    const account = setup.payoutAccount;
    const linked = account?.linkStatus === PayoutAccountLinkStatus.LINKED;
    const einvoice = setup.einvoice;

    const toSePay = async (prepare: () => Promise<{ authorizationUrl: string } | undefined>) => {
        const session = await run("sepay", prepare);
        if (session?.authorizationUrl) {
            window.location.assign(session.authorizationUrl);
        }
    };

    const check = async () => {
        const result = await run("check", () => getAPI(AdminBillingApi).lookupLinked({ bankAccountNumber: number.trim() }));
        if (result) setMatches(result.records);
    };

    const reuse = async (match: LinkedBankAccount) => {
        const result = await run(`reuse:${match.bankAccountId}`, () => getAPI(AdminBillingApi).reuseLinked({ bankAccountId: match.bankAccountId }));
        if (result) {
            setSetup(result);
            closeLink();
            notify({ message: getText(<Tlt id="admin.billing.payout.returned.linked" />), kind: "ok" });
        }
    };

    const closeLink = () => {
        setLinking(false);
        setNumber("");
        setMatches(undefined);
    };

    //-- e-invoice: the form keeps the rows of the view, so the group does not change height
    const startEdit = () => {
        const provider = einvoice?.provider || setup.providers.find((item) => item.available)?.provider || VatInvoiceProvider.VIN_CA;
        setDraft({
            provider,
            taxCode: einvoice?.taxCode || "",
            username: einvoice?.username || "",
            password: "",
            template: einvoice?.invTemplateNo && einvoice.invSeries ? templateKey({ invTemplateNo: einvoice.invTemplateNo, invSeries: einvoice.invSeries }) : "",
            mode: einvoice?.mode || VatInvoiceMode.AUTO,
        });
        setTemplates(einvoice?.templates || []);
    };

    const credentials = (value: Draft) => ({ provider: value.provider, taxCode: value.taxCode.trim(), username: value.username.trim(), password: value.password || undefined });

    const loadTemplates = async () => {
        if (!draft) return;
        const result = await run("templates", () => getAPI(AdminBillingApi).listTemplates(credentials(draft)));
        if (result) {
            setTemplates(result.templates);
            //-- one template is not a choice
            const only = result.templates.length === 1 ? templateKey(result.templates[0]) : "";
            setDraft({ ...draft, template: result.templates.some((item) => templateKey(item) === draft.template) ? draft.template : only });
        }
    };

    const saveEinvoice = async () => {
        if (!draft) return;
        const chosen = templates.find((item) => templateKey(item) === draft.template);
        const result = await run("save", () =>
            getAPI(AdminBillingApi).saveEinvoice({
                ...credentials(draft),
                mode: draft.mode,
                invTemplateNo: chosen?.invTemplateNo,
                invSeries: chosen?.invSeries,
                templateId: chosen?.templateId,
            }),
        );
        if (result) {
            setSetup(result);
            setDraft(undefined);
        }
    };

    const keepsPassword = !!einvoice?.hasPassword && draft?.provider === einvoice.provider;

    return (
        <>
            {/* payout account */}
            <div className="grp">
                <div className="ph">
                    <h2 id="payout-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.billing.payout" /></h2>
                    {linked ? (
                        <button className="btn danger" type="button" style={small} disabled={!setup.paymentConfigured || busy} onClick={() => setUnlinking(true)}>
                            <Tlt id="admin.billing.payout.unlink" />
                        </button>
                    ) : (
                        <button className="btn ghost" type="button" style={small} disabled={!setup.paymentConfigured || busy} onClick={() => setLinking(true)}>
                            <Tlt id="admin.billing.payout.link" />
                        </button>
                    )}
                </div>
                <div>
                    <div className="kv">
                        <span><Tlt id="admin.billing.payout.statusLabel" /></span>
                        <Badge group="payout" status={account?.linkStatus || PayoutAccountLinkStatus.UNLINKED} />
                    </div>
                    <div className="kv">
                        <span><Tlt id="admin.billing.payout.bank" /></span>
                        <span className="val">{(linked && account?.bankName) || <span className="meta">—</span>}</span>
                    </div>
                    <div className="kv">
                        <span><Tlt id="admin.billing.payout.number" /></span>
                        <span className="val">{(linked && account?.bankAccountNumber) || <span className="meta">—</span>}</span>
                    </div>
                    <div className="kv">
                        <span><Tlt id="admin.billing.payout.holder" /></span>
                        <span className="val">{(linked && account?.accountHolderName) || <span className="meta">—</span>}</span>
                    </div>
                </div>
                {account?.lastError && <span className="meta" style={{ color: "var(--danger)" }}>{account.lastError}</span>}
                <span className="meta">
                    <Tlt id={setup.paymentConfigured ? "admin.billing.payout.foot" : "admin.billing.payout.notConfigured"} />
                </span>
            </div>

            {/* e-invoice provider account */}
            <div className="grp">
                <div className="ph">
                    <h2 id="einvoice-h" className="lbl" style={{ margin: 0 }}><Tlt id="admin.billing.einvoice" /></h2>
                    <div style={{ display: "flex", gap: 8 }}>
                        {!draft && einvoice?.status === VatInvoiceConfigStatus.ACTIVE && (
                            <>
                                <button className="btn ghost" type="button" style={small} disabled={busy} aria-busy={running === "refresh"} onClick={async () => {
                                    const result = await run("refresh", () => getAPI(AdminBillingApi).refreshTemplates());
                                    if (result) setSetup(result);
                                }}>
                                    <Tlt id="admin.billing.einvoice.refresh" />
                                </button>
                                <button className="btn ghost" type="button" style={small} disabled={busy} onClick={() => setDisabling(true)}>
                                    <Tlt id="admin.billing.einvoice.disable" />
                                </button>
                            </>
                        )}
                        {setup.einvoiceConfigured && <PanelEdit editing={!!draft} busy={running === "save"} disabled={busy} onEdit={startEdit} onCancel={() => setDraft(undefined)} onSave={saveEinvoice} />}
                    </div>
                </div>
                <Fields busy={busy}>
                <div>
                    <div className="kv">
                        <label htmlFor="ei-provider"><Tlt id="admin.billing.einvoice.provider" /></label>
                        {draft ? (
                            <select className="in w" id="ei-provider" value={draft.provider} onChange={(event) => {
                                setDraft({ ...draft, provider: event.target.value as VatInvoiceProvider, template: "" });
                                setTemplates([]);
                            }}>
                                {setup.providers.map((item) => (
                                    <option key={item.provider} value={item.provider} disabled={!item.available}>
                                        {getText(<Tlt id={`admin.billing.provider.${item.provider}`} />)}
                                        {item.available ? "" : ` (${getText(<Tlt id="admin.billing.einvoice.unavailable" />)})`}
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <span className="val">{einvoice ? <Tlt id={`admin.billing.provider.${einvoice.provider}`} /> : <span className="meta">—</span>}</span>
                        )}
                    </div>
                    <div className="kv">
                        <label htmlFor="ei-tax"><Tlt id="admin.billing.einvoice.taxCode" /></label>
                        {draft ? (
                            <input className="in w" id="ei-tax" inputMode="numeric" value={draft.taxCode} onChange={(event) => setDraft({ ...draft, taxCode: event.target.value })} />
                        ) : (
                            <span className="val">{einvoice?.taxCode || <span className="meta">—</span>}</span>
                        )}
                    </div>
                    <div className="kv">
                        <label htmlFor="ei-user"><Tlt id="admin.billing.einvoice.username" /></label>
                        {draft ? (
                            <input className="in w" id="ei-user" autoComplete="off" value={draft.username} onChange={(event) => setDraft({ ...draft, username: event.target.value })} />
                        ) : (
                            <span className="val">{einvoice?.username || <span className="meta">—</span>}</span>
                        )}
                    </div>
                    <div className="kv">
                        <label htmlFor="ei-pass"><Tlt id="admin.billing.einvoice.password" /></label>
                        {draft ? (
                            <input
                                className="in w"
                                id="ei-pass"
                                type="password"
                                autoComplete="new-password"
                                placeholder={keepsPassword ? getText(<Tlt id="admin.billing.einvoice.passwordKept" />) : ""}
                                value={draft.password}
                                onChange={(event) => setDraft({ ...draft, password: event.target.value })}
                            />
                        ) : (
                            <span className="val">{einvoice?.hasPassword ? "••••••••" : <span className="meta">—</span>}</span>
                        )}
                    </div>
                    <div className="kv">
                        <label htmlFor="ei-template"><Tlt id="admin.billing.einvoice.template" /></label>
                        {draft ? (
                            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                {/* same -4px margins as the inline fields (base.css), so the row keeps its height */}
                                <button
                                    className="btn ghost"
                                    type="button"
                                    style={{ ...small, marginTop: -4, marginBottom: -4 }}
                                    disabled={busy || !draft.taxCode.trim() || !draft.username.trim()}
                                    aria-busy={running === "templates"}
                                    onClick={loadTemplates}>
                                    <Tlt id="admin.billing.einvoice.loadTemplates" />
                                </button>
                                <select className="in w" id="ei-template" value={draft.template} disabled={!templates.length} onChange={(event) => setDraft({ ...draft, template: event.target.value })}>
                                    <option value="">{getText(<Tlt id={templates.length ? "admin.billing.einvoice.pickTemplate" : "admin.billing.einvoice.noTemplates"} />)}</option>
                                    {templates.map((item) => (
                                        <option key={templateKey(item)} value={templateKey(item)}>{templateText(item)}</option>
                                    ))}
                                </select>
                            </div>
                        ) : (
                            <span className="val">
                                {einvoice?.invTemplateNo && einvoice.invSeries ? `${einvoice.invSeries} · ${einvoice.invTemplateNo}` : <span className="meta">—</span>}
                            </span>
                        )}
                    </div>
                    <div className="kv">
                        <label htmlFor="ei-mode"><Tlt id="admin.billing.einvoice.mode" /></label>
                        {draft ? (
                            <select className="in w" id="ei-mode" value={draft.mode} onChange={(event) => setDraft({ ...draft, mode: event.target.value as VatInvoiceMode })}>
                                {[VatInvoiceMode.AUTO, VatInvoiceMode.DRAFT].map((mode) => (
                                    <option key={mode} value={mode}>{getText(<Tlt id={`admin.billing.einvoice.mode.${mode}`} />)}</option>
                                ))}
                            </select>
                        ) : (
                            <span className="val">{einvoice ? <Tlt id={`admin.billing.einvoice.mode.${einvoice.mode}`} /> : <span className="meta">—</span>}</span>
                        )}
                    </div>
                    <div className="kv">
                        <span><Tlt id="admin.billing.einvoice.statusLabel" /></span>
                        {einvoice ? <Badge group="einvoice" status={einvoice.status} /> : <span className="val"><span className="meta"><Tlt id="admin.billing.einvoice.notSet" /></span></span>}
                    </div>
                </div>
                </Fields>
                {einvoice?.lastError && <span className="meta" style={{ color: "var(--danger)" }}>{einvoice.lastError}</span>}
                <span className="meta">
                    <Tlt id={setup.einvoiceConfigured ? "admin.billing.einvoice.foot" : "admin.billing.einvoice.notConfigured"} />
                </span>
            </div>

            {linking && (
                <AdminDialog
                    label={<Tlt id="admin.billing.payout" />}
                    title={<Tlt id="admin.billing.payout.linkTitle" />}
                    onClose={closeLink}
                    actions={
                        <>
                            <button className="btn ghost" type="button" onClick={closeLink}><Tlt id="admin.cancel" /></button>
                            <button className={`btn ${matches?.length === 0 ? "primary" : "secondary"}`} type="button" disabled={busy || !matches} aria-busy={running === "sepay"} onClick={() => toSePay(() => getAPI(AdminBillingApi).prepareLink())}>
                                <Tlt id="admin.billing.payout.toSePay" />
                            </button>
                        </>
                    }>
                    <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: 13, lineHeight: "20px" }}><Tlt id="admin.billing.payout.linkBody" /></p>
                    <Fields busy={busy}>
                    <div style={{ display: "flex", gap: 8 }}>
                        <input
                            className="in"
                            style={{ flex: 1, width: "auto", textAlign: "left" }}
                            aria-label={getText(<Tlt id="admin.billing.payout.number" />)}
                            inputMode="numeric"
                            autoFocus
                            value={number}
                            onChange={(event) => {
                                setNumber(event.target.value);
                                setMatches(undefined);
                            }}
                            onKeyDown={(event) => event.key === "Enter" && number.trim() && check()}
                        />
                        <button className="btn secondary" type="button" style={{ height: 32 }} disabled={busy || !number.trim()} aria-busy={running === "check"} onClick={check}>
                            <Tlt id="admin.billing.payout.check" />
                        </button>
                    </div>
                    </Fields>
                    {matches && (
                        <div>
                            {matches.length === 0 && <span className="meta"><Tlt id="admin.billing.payout.noMatch" /></span>}
                            {matches.map((match) => (
                                <div key={match.bankAccountId} className="kv">
                                    <span style={{ display: "flex", flexDirection: "column", gap: 2, color: "var(--ink)" }}>
                                        <span className="val">{match.bankName} · {match.bankAccountNumber}</span>
                                        <span className="meta">{match.accountHolderName}{match.serviceName ? ` · ${match.serviceName}` : ""}</span>
                                    </span>
                                    <button className="btn primary" type="button" style={small} disabled={busy} aria-busy={running === `reuse:${match.bankAccountId}`} onClick={() => reuse(match)}>
                                        <Tlt id="admin.billing.payout.reuse" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </AdminDialog>
            )}

            {unlinking && (
                <ConfirmDialog
                    label={<Tlt id="admin.billing.payout" />}
                    title={<Tlt id="admin.billing.payout.unlinkTitle" />}
                    body={<Tlt id="admin.billing.payout.unlinkBody" />}
                    confirm={<Tlt id="admin.billing.payout.toSePay" />}
                    danger
                    busy={running === "sepay"}
                    onClose={() => setUnlinking(false)}
                    onConfirm={() => toSePay(() => getAPI(AdminBillingApi).prepareUnlink())}
                />
            )}

            {disabling && (
                <ConfirmDialog
                    label={<Tlt id="admin.billing.einvoice" />}
                    title={<Tlt id="admin.billing.einvoice.disableTitle" />}
                    body={<Tlt id="admin.billing.einvoice.disableBody" />}
                    confirm={<Tlt id="admin.billing.einvoice.disable" />}
                    danger
                    busy={running === "disable"}
                    onClose={() => setDisabling(false)}
                    onConfirm={async () => {
                        const result = await run("disable", () => getAPI(AdminBillingApi).disableEinvoice());
                        if (result) setSetup(result);
                        setDisabling(false);
                    }}
                />
            )}
        </>
    );
}
