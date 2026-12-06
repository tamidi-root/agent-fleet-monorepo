import { Icon } from "ui";

import { ConnectorKind } from "common";

import azureDevops from "../assets/connectors/azure-devops.svg";
import github from "../assets/connectors/github.svg";
import jira from "../assets/connectors/jira.svg";
import mcp from "../assets/connectors/mcp.svg";
import notion from "../assets/connectors/notion.svg";

//-- the providers' own logos where we have them
const LOGOS: Partial<Record<ConnectorKind, string>> = {
    [ConnectorKind.MCP]: mcp,
    [ConnectorKind.JIRA]: jira,
    [ConnectorKind.NOTION]: notion,
    [ConnectorKind.GITHUB]: github,
    [ConnectorKind.AZURE_DEVOPS]: azureDevops,
};


export function ConnectorIcon({ kind, size = 24 }: { kind: ConnectorKind; size?: number }) {
    const logo = LOGOS[kind];
    if (logo) return <img src={logo} width={size} height={size} alt="" style={{ objectFit: "contain" }} />;
    //-- a line icon for the others
    return <Icon name={kind === ConnectorKind.GOOGLE_CHAT ? "message" : "connectors"} size={size} />;
}
