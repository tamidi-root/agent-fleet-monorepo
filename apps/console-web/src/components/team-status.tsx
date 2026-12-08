import { Tlt } from "@clairejs/react";

import { AgentStatus, Role } from "common";

import "./team-shared.css";

//-- One mapping for agent states (design system · Status): badge class per state.
const STATUS_CLASS: Record<AgentStatus, string> = {
    [AgentStatus.NO_COMPUTER]: "nocomp",
    [AgentStatus.EQUIPPING]: "equip",
    [AgentStatus.AVAILABLE]: "avail",
    [AgentStatus.WORKING]: "working",
    [AgentStatus.REVIEWING]: "working",
    [AgentStatus.SLEEPING]: "sleeping",
    [AgentStatus.RETURNING]: "equip",
    [AgentStatus.ACTION]: "action",
    [AgentStatus.OFFLINE]: "offline",
    [AgentStatus.DEACTIVATING]: "equip",
    [AgentStatus.DEACTIVATED]: "retired",
    [AgentStatus.DELETED]: "retired",
};

const PULSING = [AgentStatus.WORKING, AgentStatus.REVIEWING];

export function StatusBadge({ status }: { status: AgentStatus }) {
    return (
        <span className={`b ${STATUS_CLASS[status]}`}>
            <span className={`d ${PULSING.includes(status) ? "af-pulse" : ""}`} />
            <Tlt id={`team.status.${status}`} />
        </span>
    );
}

//-- One color per role: amber for the secretary, blue for a PM, green for an engineer.
const ROLE_TONE: Record<Role, string> = { [Role.SECRETARY]: "amber", [Role.PROJECT_MANAGER]: "blue", [Role.ENGINEER]: "signal" };

//-- Initial avatar in its role's color, dashed while waiting for a computer or deactivated.
//-- With an uploaded image, the image fills the same square.
export function AgentAvatar({ name, role, status, size, src }: { name: string; role?: Role; status?: AgentStatus; size: number; src?: string }) {
    const waiting = status === AgentStatus.NO_COMPUTER || status === AgentStatus.DEACTIVATED;
    const tone = role ? ROLE_TONE[role] : "plain";
    //-- the border grows with the avatar (its role colour reads at a glance): 1px small, 2px mid, 3px on the list

    return (
        <span
            className={`tav tav-${tone}`}
            role="img"
            aria-label={name}
            style={{ width: size, height: size, fontSize: Math.round(size * 0.4), borderWidth: Math.max(1, Math.round(size / 24)), borderStyle: waiting ? "dashed" : "solid" }}>
            {src ? <img src={src} alt="" /> : name.trim().charAt(0).toUpperCase()}
        </span>
    );
}
