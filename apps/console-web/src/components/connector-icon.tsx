import { Icon } from "ui";

import { ConnectorKind } from "common";

import azureDevops from "../assets/connectors/azure-devops.svg";
import github from "../assets/connectors/github.svg";
import imap from "../assets/connectors/imap.svg";
import atlassian from "../assets/connectors/jira.svg";
import notion from "../assets/connectors/notion.svg";
import plane from "../assets/connectors/plane.svg";

//-- the providers' own logos where we have them
const LOGOS: Partial<Record<ConnectorKind, string>> = {
    [ConnectorKind.ATLASSIAN]: atlassian,
    [ConnectorKind.NOTION]: notion,
    [ConnectorKind.PLANE]: plane,
    [ConnectorKind.GITHUB]: github,
    [ConnectorKind.AZURE_DEVOPS]: azureDevops,
    [ConnectorKind.IMAP]: imap,
};

export function ConnectorIcon({ kind, size = 24 }: { kind: ConnectorKind; size?: number }) {
    const logo = LOGOS[kind];
    if (logo) return <img src={logo} width={size} height={size} alt="" style={{ objectFit: "contain" }} />;
    //-- a line icon for the others
    return <Icon name={kind === ConnectorKind.GOOGLE_CHAT ? "message" : "connectors"} size={size} />;
}
