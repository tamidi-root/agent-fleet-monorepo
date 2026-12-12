import { Fragment, type ReactNode } from "react";

import { SecretChip, SecretText } from "./secret-text";

//-- The little Markdown agents write in chat (bold, code, code blocks, links, headings, lists, tables), rendered as React elements:
//-- never as HTML, so a message can't inject markup. Anything else stays plain text.

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;

//-- a marked secret ([[…]], ||…||) is a masked chip wherever it is in a line
const inline = (text: string): ReactNode[] => [<SecretText key="s" text={text} plain={formatted} />];

const formatted = (text: string): ReactNode[] =>
    text.split(INLINE).map((part, index) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={index}>{part.slice(2, -2)}</strong>;
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={index} className="mono" style={{ fontSize: 12, padding: "0 4px", background: "var(--bg-200)", borderRadius: 3 }}>{part.slice(1, -1)}</code>;
        const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
        if (link) return <a key={index} href={link[2]} target="_blank" rel="noreferrer noopener">{link[1]}</a>;
        return <Fragment key={index}>{part}</Fragment>;
    });

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());

export function Markdown({ text }: { text: string }) {
    const lines = text.replace(/\r/g, "").split("\n");
    const blocks: ReactNode[] = [];
    let index = 0;

    while (index < lines.length) {
        const line = lines[index];
        if (!line.trim()) {
            index++;
            continue;
        }
        //-- a ```secret block: one masked chip
        if (/^\s*```secret\s*$/.test(line)) {
            const value: string[] = [];
            index++;
            while (index < lines.length && !/^\s*```/.test(lines[index])) {
                value.push(lines[index]);
                index++;
            }
            index++;
            blocks.push(<div key={blocks.length}><SecretChip value={value.join("\n").trim()} /></div>);
            continue;
        }
        if (/^\s*```/.test(line)) {
            const code: string[] = [];
            index++;
            while (index < lines.length && !/^\s*```/.test(lines[index])) {
                code.push(lines[index]);
                index++;
            }
            index++;
            blocks.push(<pre key={blocks.length} className="code" style={{ margin: 0, fontSize: 12, overflowX: "auto", maxWidth: "100%", overflowWrap: "normal" }}>{code.join("\n")}</pre>);
            continue;
        }
        if (/^\s*\|/.test(line)) {
            const rows: string[][] = [];
            while (index < lines.length && /^\s*\|/.test(lines[index])) {
                if (!/^\s*\|?\s*:?-{2,}/.test(lines[index])) rows.push(cells(lines[index]));
                index++;
            }
            const [head, ...body] = rows;
            blocks.push(
                <table key={blocks.length} style={{ borderCollapse: "collapse", fontSize: 13 }}>
                    <thead><tr>{head?.map((cell, at) => <th key={at} style={{ textAlign: "left", padding: "4px 10px 4px 0", borderBottom: "1px solid var(--line-200)" }}>{inline(cell)}</th>)}</tr></thead>
                    <tbody>{body.map((row, at) => <tr key={at}>{row.map((cell, col) => <td key={col} style={{ padding: "4px 10px 4px 0", borderBottom: "1px solid var(--line-100)" }}>{inline(cell)}</td>)}</tr>)}</tbody>
                </table>,
            );
            continue;
        }
        if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
            const ordered = /^\s*\d+\./.test(line);
            const items: string[] = [];
            while (index < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[index])) {
                items.push(lines[index].replace(/^\s*([-*]|\d+\.)\s+/, ""));
                index++;
            }
            const List = ordered ? "ol" : "ul";
            blocks.push(<List key={blocks.length} style={{ margin: 0, paddingLeft: 20 }}>{items.map((item, at) => <li key={at}>{inline(item)}</li>)}</List>);
            continue;
        }
        const heading = line.match(/^#{1,4}\s+(.*)$/);
        if (heading) {
            blocks.push(<strong key={blocks.length} style={{ display: "block" }}>{inline(heading[1])}</strong>);
            index++;
            continue;
        }
        const paragraph: string[] = [];
        while (index < lines.length && lines[index].trim() && !/^\s*(\||[-*]\s|\d+\.\s|#|```)/.test(lines[index])) {
            paragraph.push(lines[index]);
            index++;
        }
        blocks.push(<p key={blocks.length} style={{ margin: 0 }}>{paragraph.map((part, at) => <Fragment key={at}>{at > 0 && <br />}{inline(part)}</Fragment>)}</p>);
    }

    return <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 14, lineHeight: "20px" }}>{blocks}</div>;
}
