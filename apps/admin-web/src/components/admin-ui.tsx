import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect, type ReactNode } from "react";

import { AdminTenantStatus, BillState, SkillVersionStatus } from "common";

//-- Small pieces shared by the admin pages. They render inside a page wrapper (.pg-<screen>), so the
//-- mockup classes (.btn, .b, .lbl, ...) apply.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

//-- billing periods are calendar months in UTC
export const utcDay = (timestamp: number) => new Date(timestamp).getUTCDate();
export const utcMonth = (timestamp: number) => MONTHS[new Date(timestamp).getUTCMonth()];
export const utcMonthYear = (timestamp: number) => `${utcMonth(timestamp)} ${new Date(timestamp).getUTCFullYear()}`;

//-- a link that navigates inside the app
export function useGo() {
    const navigator = useNavigator();
    return (path: string) => (event: React.MouseEvent) => {
        event.preventDefault();
        navigator.navigate(path);
    };
}

const TENANT_BADGE: Record<AdminTenantStatus, string> = {
    [AdminTenantStatus.ACTIVE]: "ok",
    [AdminTenantStatus.ONBOARDING]: "trans",
    [AdminTenantStatus.SUSPENDED]: "idle",
};

export function TenantStatusBadge({ status }: { status: AdminTenantStatus }) {
    return (
        <span className={`b ${TENANT_BADGE[status]}`}>
            <span className="d" />
            <Tlt id={`admin.tenantStatus.${status}`} />
        </span>
    );
}

//-- a bill is overdue: the company is read-only and its agents are stopped
export function RestrictedBadge() {
    return (
        <span className="b hot">
            <span className="d" />
            <Tlt id="admin.tenant.restricted" />
        </span>
    );
}

const BILL_BADGE: Record<BillState, string> = {
    [BillState.IN_PROGRESS]: "trans",
    [BillState.DUE]: "act",
    [BillState.OVERDUE]: "hot",
    [BillState.PAID]: "ok",
};

export function BillStateBadge({ state }: { state: BillState }) {
    return (
        <span className={`b ${BILL_BADGE[state]}`}>
            <span className="d" />
            <Tlt id={`admin.tenant.billState.${state}`} />
        </span>
    );
}

//-- an amount in the bill's quote currency (VND shows ₫)
export const formatQuote = (amount: number | undefined, currency: string | undefined) =>
    amount ? `${amount.toLocaleString("en-US")} ${currency === "VND" ? "₫" : currency || ""}`.trim() : "";

//-- deprecated versions that still have agents stand out
//-- current = blue, other published versions = green (active), deprecated = grey, draft = amber
export function VersionStatusBadge({ status, current }: { status: SkillVersionStatus; current?: boolean }) {
    //-- the skill's current version is blue whatever status is stored (data from before the migration says CURRENT)
    const isCurrent = current && status !== SkillVersionStatus.DRAFT;
    const cls = isCurrent ? "trans" : status === SkillVersionStatus.PUBLISHED ? "ok" : status === SkillVersionStatus.DRAFT ? "act" : "idle";
    return (
        <span className={`b ${cls}`}>
            <span className="d" />
            <Tlt id={isCurrent ? "admin.versionStatus.CURRENT" : `admin.versionStatus.${status}`} />
        </span>
    );
}

export function Agents({ count }: { count: number }) {
    return <Tlt id={count === 1 ? "admin.count.agent" : "admin.count.agents"} data={{ count: String(count) }} />;
}

//-- busy: the save is in flight (spins); disabled: another request of the panel is
export function PanelEdit({ editing, onEdit, onCancel, onSave, busy, disabled }: { editing: boolean; onEdit: () => void; onCancel: () => void; onSave: () => void; busy?: boolean; disabled?: boolean }) {
    if (!editing) {
        return (
            <button className="btn ghost" type="button" onClick={onEdit} style={{ height: 28, padding: "0 8px", fontSize: 12 }}>
                <Tlt id="admin.edit" />
            </button>
        );
    }

    return (
        <div style={{ display: "flex", gap: 8 }}>
            <button className="btn ghost" type="button" onClick={onCancel} style={{ height: 28, padding: "0 8px", fontSize: 12 }}>
                <Tlt id="admin.cancel" />
            </button>
            <button className="btn primary" type="button" onClick={onSave} disabled={busy || disabled} aria-busy={busy} style={{ height: 28, padding: "0 10px", fontSize: 12 }}>
                <Tlt id="admin.save" />
            </button>
        </div>
    );
}

//-- modal dialog, as in the design's dialogs: label, title, body, actions
export function AdminDialog({ label, title, children, actions, onClose, wide }: { label: ReactNode; title: ReactNode; children?: ReactNode; actions: ReactNode; onClose: () => void; wide?: boolean }) {
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    return (
        <div
            onClick={(event) => event.target === event.currentTarget && onClose()}
            style={{ position: "fixed", inset: 0, zIndex: 20, background: "#000000B3", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "72px 16px", overflowY: "auto" }}>
            <section role="dialog" aria-modal="true" aria-labelledby="dlg-h" style={{ width: "100%", maxWidth: wide ? 760 : 520, background: "var(--bg-200)", border: "1px solid var(--line-200)", borderRadius: 4, boxShadow: "var(--raise)", padding: 28, display: "flex", flexDirection: "column", gap: 18 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="lbl">{label}</span>
                    <h2 id="dlg-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>{title}</h2>
                </div>
                {children}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 14, borderTop: "1px solid var(--line-100)" }}>{actions}</div>
            </section>
        </div>
    );
}

//-- a yes/no confirmation in the dialog frame
export function ConfirmDialog({ label, title, body, confirm, danger, busy, onConfirm, onClose }: { label: ReactNode; title: ReactNode; body: ReactNode; confirm: ReactNode; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
    return (
        <AdminDialog
            label={label}
            title={title}
            onClose={onClose}
            actions={
                <>
                    <button className="btn ghost" type="button" onClick={onClose}><Tlt id="admin.cancel" /></button>
                    <button className={`btn ${danger ? "danger" : "primary"}`} type="button" onClick={onConfirm} disabled={busy} aria-busy={busy}>{confirm}</button>
                </>
            }>
            <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: 13, lineHeight: "20px" }}>{body}</p>
        </AdminDialog>
    );
}
