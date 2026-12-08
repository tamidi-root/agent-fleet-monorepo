import { Tlt } from "@clairejs/react";
import { type CSSProperties, useEffect, type ReactNode } from "react";

import { AgentStatus, formatAge, formatCents, ProjectStatus } from "common";

export const initial = (name: string) => name.trim().charAt(0).toUpperCase() || "?";

export const skillText = (skills: string[]) => skills.join(" · ");

//-- an agent's picture (its initial without one), at the size the surrounding .av gives it
export const MemberAvatar = ({ agent, style }: { agent: { name: string; avatarUrl?: string }; style?: CSSProperties }) => (
    <span className="av" style={{ ...style, ...(agent.avatarUrl && { overflow: "hidden", padding: 0 }) }}>
        {agent.avatarUrl ? <img src={agent.avatarUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} /> : initial(agent.name)}
    </span>
);

//-- how many skills an agent has (the names in a tooltip): a list of them doesn't fit a picker row
export const SkillCount = ({ skills }: { skills: string[] }) => (
    <span title={skillText(skills)}>
        <Tlt id={skills.length === 1 ? "projects.skillCount.one" : "projects.skillCount"} data={{ count: String(skills.length) }} />
    </span>
);

//-- $80 for whole dollars, $65.60 otherwise
//-- a release as people read it: 0.11.0+fa04b97 → 0.11.0 (the build stays in its tooltip)
export const release = (version: string) => version.split("+")[0];

export const formatBudget = (cents: number) => formatCents(cents).replace(/\.00$/, "");

const AGENT_STATUS_CLASS: Record<AgentStatus, string> = {
    [AgentStatus.WORKING]: "okb",
    [AgentStatus.AVAILABLE]: "okb",
    [AgentStatus.REVIEWING]: "wait",
    [AgentStatus.EQUIPPING]: "wait",
    [AgentStatus.RETURNING]: "wait",
    [AgentStatus.SLEEPING]: "idle",
    [AgentStatus.NO_COMPUTER]: "idle",
    [AgentStatus.ACTION]: "act",
    [AgentStatus.OFFLINE]: "off",
    [AgentStatus.DEACTIVATING]: "wait",
    [AgentStatus.DEACTIVATED]: "idle",
    [AgentStatus.DELETED]: "idle",
};

const PROJECT_STATUS_CLASS: Record<ProjectStatus, string> = {
    [ProjectStatus.ACTIVE]: "okb",
    [ProjectStatus.WAITING]: "act",
    [ProjectStatus.PAUSED]: "idle",
};

export function AgentBadge({ status }: { status: AgentStatus }) {
    return (
        <span className={`b ${AGENT_STATUS_CLASS[status]}`}>
            <span className="d" />
            <Tlt id={`projects.agentStatus.${status}`} />
        </span>
    );
}

export function ProjectBadge({ status }: { status: ProjectStatus }) {
    return (
        <span className={`b ${PROJECT_STATUS_CLASS[status]}`}>
            <span className="d" />
            <Tlt id={`projects.status.${status}`} />
        </span>
    );
}

//-- "4m ago", "just now", or a date once it is older than a week
export function Ago({ timestamp }: { timestamp?: number }) {
    const age = formatAge(timestamp);

    if (!age) return <>—</>;
    if (age === "now") return <Tlt id="projects.justNow" />;
    if (age.includes(" ")) return <>{age}</>;
    return <Tlt id="projects.ago" data={{ age }} />;
}

export function Toggle({ checked, onChange, labelledBy }: { checked: boolean; onChange: (checked: boolean) => void; labelledBy: string }) {
    return <button className="tg" type="button" role="switch" aria-checked={checked} aria-labelledby={labelledBy} onClick={() => onChange(!checked)} />;
}

//-- Modal frame from the mockups: dimmed backdrop, panel at the top; Escape and a backdrop click close it.
export function ProjectsDialog({ labelledBy, width, onClose, children }: { labelledBy: string; width: number; onClose: () => void; children: ReactNode }) {
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    return (
        <div
            onClick={(event) => event.target === event.currentTarget && onClose()}
            style={{ position: "fixed", inset: 0, zIndex: 20, background: "var(--overlay)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "72px 16px", overflowY: "auto" }}>
            <section
                role="dialog"
                aria-modal="true"
                aria-labelledby={labelledBy}
                style={{ width: "100%", maxWidth: width, background: "var(--bg-200)", border: "1px solid var(--line-200)", borderRadius: 4, boxShadow: "var(--raise)", padding: 28, display: "flex", flexDirection: "column", gap: 18 }}>
                {children}
            </section>
        </div>
    );
}

export const cancelClick = (handler: () => void) => (event: React.MouseEvent) => {
    event.preventDefault();
    handler();
};
