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

//-- Initial avatar: cyan for the secretary, green once equipped, dashed while waiting for a computer or deactivated.
//-- With an uploaded image, the image fills the same square.
export function AgentAvatar({ name, role, status, size, src }: { name: string; role?: Role; status?: AgentStatus; size: number; src?: string }) {
    const waiting = status === AgentStatus.NO_COMPUTER || status === AgentStatus.DEACTIVATED;
    const tone = role === Role.SECRETARY ? "cyan" : waiting || !status ? "plain" : "signal";

    return (
        <span
            className={`tav tav-${tone}`}
            role="img"
            aria-label={name}
            style={{ width: size, height: size, fontSize: Math.round(size * 0.4), borderStyle: waiting ? "dashed" : "solid" }}>
            {src ? <img src={src} alt="" /> : name.trim().charAt(0).toUpperCase()}
        </span>
    );
}
