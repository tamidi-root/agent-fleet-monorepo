import { Tlt } from "@clairejs/react";
import { useEffect, useRef, useState } from "react";

import { IMAGE_EXTENSIONS } from "common";

import { UploadError, uploadImage } from "../helpers/upload";

import "./team-shared.css";

//-- A picked avatar: the temporary key to send with the agent, and a local preview until it's saved.
export interface AvatarDraft {
    key: string;
    preview: string;
}

const ACCEPT = IMAGE_EXTENSIONS.map((extension) => `.${extension}`).join(",");

//-- "Upload avatar" uploads right away; "Remove" shows once there is one. Errors go below the row (`error`).
export function useAvatarUpload(onUploaded: (draft: AvatarDraft) => void) {
    const input = useRef<HTMLInputElement>(null);
    const [progress, setProgress] = useState<number>();
    const [error, setError] = useState<UploadError["reason"]>();

    const pick = async (file?: File) => {
        if (!file) return;
        setError(undefined);
        setProgress(0);
        try {
            const key = await uploadImage(file, setProgress);
            onUploaded({ key, preview: URL.createObjectURL(file) });
        } catch (reason) {
            setError(reason instanceof UploadError ? reason.reason : "failed");
        } finally {
            setProgress(undefined);
            if (input.current) input.current.value = "";
        }
    };

    const uploading = progress !== undefined;

    //-- `compact`: text links that fit a 20px key/value row (inline edit)
    const buttons = ({ hasAvatar, onRemove, disabled, compact }: { hasAvatar: boolean; onRemove: () => void; disabled?: boolean; compact?: boolean }) => (
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <input ref={input} type="file" accept={ACCEPT} hidden onChange={(event) => pick(event.target.files?.[0])} />
            <button className={compact ? "tav-remove" : "btn secondary"} type="button" disabled={uploading || disabled} aria-busy={uploading} onClick={() => input.current?.click()}>
                {uploading ? (
                    <Tlt id="team.avatar.uploading" data={{ percent: String(Math.round((progress || 0) * 100)) }} />
                ) : (
                    <Tlt id={hasAvatar ? "team.avatar.change" : "team.avatar.upload"} />
                )}
            </button>
            {hasAvatar && !uploading && (
                <button
                    className="tav-remove tav-danger"
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                        setError(undefined);
                        onRemove();
                    }}>
                    <Tlt id="team.avatar.remove" />
                </button>
            )}
        </div>
    );

    const message = error && (
        <span className="help" role="alert" style={{ color: "var(--danger)" }}>
            <Tlt id={`team.avatar.error.${error}`} />
        </span>
    );

    return { buttons, message, uploading };
}

//-- revoke a local preview once it's replaced or the form goes away
export function usePreviewCleanup(preview?: string) {
    useEffect(
        () => () => {
            if (preview) URL.revokeObjectURL(preview);
        },
        [preview],
    );
}
