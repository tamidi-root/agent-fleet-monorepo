import { Icon } from "ui";

import { ConnectorKind } from "common";

import azureDevops from "../assets/connectors/azure-devops.svg";
import githubLight from "../assets/connectors/github-light.svg";
import github from "../assets/connectors/github.svg";
import googleChat from "../assets/connectors/google-chat.svg";
import imap from "../assets/connectors/imap.svg";
import atlassian from "../assets/connectors/jira.svg";
import notion from "../assets/connectors/notion.svg";
import planeLight from "../assets/connectors/plane-light.svg";
import plane from "../assets/connectors/plane.svg";
import "./connector-icon.css";

//-- the providers' own logos where we have them; a pair is drawn for each theme (dark ink for light, light ink for dark)
const LOGOS: Partial<Record<ConnectorKind, string | { light: string; dark: string }>> = {
    [ConnectorKind.ATLASSIAN]: atlassian,
    [ConnectorKind.NOTION]: notion,
    [ConnectorKind.PLANE]: { light: plane, dark: planeLight },
    [ConnectorKind.GITHUB]: { light: github, dark: githubLight },
    [ConnectorKind.AZURE_DEVOPS]: azureDevops,
    [ConnectorKind.IMAP]: imap,
    [ConnectorKind.GOOGLE_CHAT_READ]: googleChat,
};

export function ConnectorIcon({ kind, size = 24 }: { kind: ConnectorKind; size?: number }) {
    const logo = LOGOS[kind];
    const image = (src: string, className?: string) => <img className={className} src={src} width={size} height={size} alt="" style={{ objectFit: "contain" }} />;
    if (typeof logo === "string") return image(logo);
    if (logo)
        return (
            <>
                {image(logo.light, "connector-logo on-light")}
                {image(logo.dark, "connector-logo on-dark")}
            </>
        );
    //-- a line icon for the others
    return <Icon name={kind === ConnectorKind.GOOGLE_CHAT ? "message" : "connectors"} size={size} />;
}
