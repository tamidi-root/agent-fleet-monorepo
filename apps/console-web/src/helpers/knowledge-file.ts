import { getAPI } from "@clairejs/client";

import {
    KnowledgeApi,
    type KnowledgeFile,
    KnowledgeFileGroup,
    type KnowledgeFileInfo,
    type KnowledgeLimits,
    knowledgeFileGroup,
    knowledgeSizeLimit,
    randomBytes,
    toBase64Url,
} from "common";

//-- A knowledge file (docs/shared-memory-plan.md, "Knowledge files"): checked here against the platform's limits before
//-- anything is uploaded, encrypted in this browser with a key of its own, and uploaded to the company's storage. The
//-- key goes only into the item's sealed content.

export type FileRefusal = { reason: "type" } | { reason: "size"; limit: number; size: number } | { reason: "rows" | "columns"; limit: number; count: number } | { reason: "unreadable" };

const u16 = (view: DataView, at: number) => view.getUint16(at, true);
const u32 = (view: DataView, at: number) => view.getUint32(at, true);

//-- a zip entry's bytes, inflated with the browser's own decompressor
const inflate = async (data: Uint8Array<ArrayBuffer>) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());

//-- the sheets of an .xlsx (a zip): each sheet's XML
const sheets = async (buffer: ArrayBuffer): Promise<string[]> => {
    const view = new DataView(buffer);
    let end = buffer.byteLength - 22;
    while (end >= 0 && u32(view, end) !== 0x06054b50) end--;
    if (end < 0) throw new Error("not a zip");
    const count = u16(view, end + 10);
    let at = u32(view, end + 16);
    const out: string[] = [];
    for (let entry = 0; entry < count; entry++) {
        const method = u16(view, at + 10);
        const size = u32(view, at + 20);
        const nameLength = u16(view, at + 28);
        const skip = nameLength + u16(view, at + 30) + u16(view, at + 32);
        const local = u32(view, at + 42);
        const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength));
        at += 46 + skip;
        if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
        const start = local + 30 + u16(view, local + 26) + u16(view, local + 28);
        const raw = new Uint8Array(buffer, start, size);
        out.push(new TextDecoder().decode(method === 8 ? await inflate(raw) : raw));
    }
    return out;
};

const columnNumber = (letters: string) => [...letters].reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0);

//-- an .xlsx's rows (every sheet together) and columns (its widest sheet), from the cells in it
export const sheetSize = async (buffer: ArrayBuffer) => {
    let rows = 0;
    let columns = 0;
    for (const xml of await sheets(buffer)) {
        rows += (xml.match(/<row[\s>]/g) || []).length;
        for (const match of xml.matchAll(/<c\s[^>]*\br="([A-Z]{1,3})\d+"/g)) columns = Math.max(columns, columnNumber(match[1]));
    }
    return { rows, columns };
};

//-- the file's type group if it is within the platform's limits; else why not
export const checkKnowledgeFile = async (file: File, limits: KnowledgeLimits): Promise<{ group: KnowledgeFileGroup } | { refused: FileRefusal }> => {
    const group = knowledgeFileGroup(file.name);
    if (!group) return { refused: { reason: "type" } };
    const { bytes } = knowledgeSizeLimit(limits, group);
    if (file.size > bytes) return { refused: { reason: "size", limit: bytes, size: file.size } };
    if (group === KnowledgeFileGroup.XLSX) {
        try {
            const { rows, columns } = await sheetSize(await file.arrayBuffer());
            if (rows > limits.KNOWLEDGE_XLSX_MAX_ROWS) return { refused: { reason: "rows", limit: limits.KNOWLEDGE_XLSX_MAX_ROWS, count: rows } };
            if (columns > limits.KNOWLEDGE_XLSX_MAX_COLUMNS) return { refused: { reason: "columns", limit: limits.KNOWLEDGE_XLSX_MAX_COLUMNS, count: columns } };
        } catch {
            return { refused: { reason: "unreadable" } };
        }
    }
    return { group };
};

//-- encrypted here, uploaded; what the sealed content holds, and what the platform keeps
export const uploadKnowledgeFile = async (file: File, group: KnowledgeFileGroup): Promise<{ sealed: KnowledgeFile; info: KnowledgeFileInfo } | undefined> => {
    const key = randomBytes(32);
    const nonce = randomBytes(12);
    const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
    const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, await file.arrayBuffer()));
    const upload = await getAPI(KnowledgeApi).fileUpload({ group, size: body.byteLength });
    if (!upload) return undefined;
    const put = await fetch(upload.url, { method: "PUT", body });
    if (!put.ok) throw new Error(`upload failed (${put.status})`);
    return {
        sealed: { name: file.name, type: file.type, size: file.size, objectKey: upload.objectKey, key: toBase64Url(key), nonce: toBase64Url(nonce) },
        info: { objectKey: upload.objectKey, group, size: body.byteLength },
    };
};
