import { getText, Tlt } from "@clairejs/react";
import { Icon } from "ui";
import { useEffect } from "react";
import { createPortal } from "react-dom";

//-- an image full size over the page: centered on a dark backdrop; the close button, Escape or a click outside close it
export function ImagePreview({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    return createPortal(
        <div
            role="dialog"
            aria-modal="true"
            aria-label={name}
            onClick={(event) => event.target === event.currentTarget && onClose()}
            style={{ position: "fixed", inset: 0, zIndex: 50, background: "rgba(0, 0, 0, 0.8)", display: "flex", alignItems: "center", justifyContent: "center", padding: 48 }}>
            <img src={url} alt={name} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: 4, display: "block" }} />
            <button
                type="button"
                onClick={onClose}
                aria-label={getText(<Tlt id="team.chat.closePreview" />)}
                style={{ position: "absolute", top: 16, right: 16, width: 36, height: 36, display: "flex", alignItems: "center", justifyContent: "center", border: 0, borderRadius: "50%", background: "rgba(255, 255, 255, 0.15)", color: "#fff", cursor: "pointer" }}>
                <Icon name="close" size={20} />
            </button>
        </div>,
        document.body,
    );
}
