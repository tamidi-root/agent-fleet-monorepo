import { ConnectorKind } from "common";

import azureDevops from "../assets/connectors/azure-devops.svg";
import github from "../assets/connectors/github.svg";
import jira from "../assets/connectors/jira.svg";
import lark from "../assets/connectors/lark.svg";
import mcp from "../assets/connectors/mcp.svg";
import notion from "../assets/connectors/notion.svg";
import slack from "../assets/connectors/slack.svg";

//-- the providers' own logos where we have them
const LOGOS: Partial<Record<ConnectorKind, string>> = {
    [ConnectorKind.MCP]: mcp,
    [ConnectorKind.SLACK]: slack,
    [ConnectorKind.LARK]: lark,
    [ConnectorKind.JIRA]: jira,
    [ConnectorKind.NOTION]: notion,
    [ConnectorKind.GITHUB]: github,
    [ConnectorKind.AZURE_DEVOPS]: azureDevops,
};

//-- a line drawing for the others
const PATHS: Record<ConnectorKind, string> = {
    [ConnectorKind.MCP]: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
    [ConnectorKind.SLACK]: "M9 4v16M15 4v16M4 9h16M4 15h16",
    [ConnectorKind.LARK]: "M3 12l18-8-6 17-3-7zM12 14l9-10",
    [ConnectorKind.JIRA]: "M4 4h16v16H4zM8 9h8M8 13h5",
    [ConnectorKind.NOTION]: "M5 3h14v18H5zM9 8v8M9 8l6 8M15 8v8",
    [ConnectorKind.GITHUB]: "M6 3v12M18 9v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 15c0-4 12-2 12-6",
    [ConnectorKind.AZURE_DEVOPS]: "M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10",
    [ConnectorKind.GOOGLE_CHAT]: "M4 5h16v11H9l-5 4z",
};

export function ConnectorIcon({ kind, size = 24 }: { kind: ConnectorKind; size?: number }) {
    const logo = LOGOS[kind];
    if (logo) return <img src={logo} width={size} height={size} alt="" style={{ objectFit: "contain" }} />;
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden="true">
            <path d={PATHS[kind]} />
        </svg>
    );
}
