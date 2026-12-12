import { getText, Tlt } from "@clairejs/react";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "ui";

import { type ChatFile, type ChatFileUrl, fromBase64Url } from "common";

import { ImagePreview } from "./image-preview";

//-- A file in a console chat (the chat with one agent, a project's team chat): shown and downloaded through a signed link,
//-- decrypted here with the key that came in its message (helpers/chat-files.ts encrypts it).

const decryptFile = async (file: ChatFile, cipher: ArrayBuffer) => {
    const aes = await crypto.subtle.importKey("raw", fromBase64Url(file.key), "AES-GCM", false, ["decrypt"]);
    return new Blob([await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(file.nonce) }, aes, cipher)], { type: file.type });
};

//-- a link to read a stored chat file (of the message it came with)
export type FileLink = (file: ChatFile, messageId: string) => Promise<ChatFileUrl | undefined>;

export function FileView({ file, messageId, link }: { file: ChatFile; messageId: string; link: FileLink }) {
    const [url, setUrl] = useState<string>();
    const [previewing, setPreviewing] = useState(false);
    const [downloading, setDownloading] = useState(false);
    const closePreview = useCallback(() => setPreviewing(false), []);
    const image = file.type.startsWith("image/");

    const load = useCallback(async () => {
        const signed = await link(file, messageId);
        if (!signed) return undefined;
        const blob = await decryptFile(file, await (await fetch(signed.url)).arrayBuffer());
        return URL.createObjectURL(blob);
    }, [file, link, messageId]);

    useEffect(() => {
        if (!image) return;
        let revoked: string | undefined;
        void load().then((objectUrl) => {
            revoked = objectUrl;
            setUrl(objectUrl);
        });
        return () => {
            if (revoked) URL.revokeObjectURL(revoked);
        };
    }, [image, load]);

    const download = async () => {
        if (downloading) return;
        setDownloading(true);
        try {
            const objectUrl = url || (await load());
            if (!objectUrl) return;
            const link = document.createElement("a");
            link.href = objectUrl;
            link.download = file.name;
            link.click();
        } finally {
            setDownloading(false);
        }
    };

    //-- images show inline; every file, image or not, has its name and a download button
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, alignSelf: "flex-start", maxWidth: 360 }}>
            {image && url && (
                <button type="button" onClick={() => setPreviewing(true)} aria-label={getText(<Tlt id="team.chat.preview" data={{ name: file.name }} />)} style={{ padding: 0, border: 0, background: "none", cursor: "zoom-in", alignSelf: "flex-start" }}>
                    <img src={url} alt={file.name} style={{ maxWidth: "100%", maxHeight: 320, borderRadius: 4, display: "block" }} />
                </button>
            )}
            {previewing && url && <ImagePreview url={url} name={file.name} onClose={closePreview} />}
            <div style={{ display: "flex", alignItems: "center", gap: 8, border: "1px solid var(--line-200)", borderRadius: 4, padding: "6px 8px" }}>
                {!image && <Icon name="file" size={20} />}
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.name}</span>
                <span className="meta">{Math.ceil(file.size / 1024)} KB</span>
                <button className="btn ghost sm" type="button" onClick={download} disabled={downloading} aria-busy={downloading} aria-label={getText(<Tlt id="team.chat.download" data={{ name: file.name }} />)}>
                    <Icon name="download" size={16} />
                </button>
            </div>
        </div>
    );
}

