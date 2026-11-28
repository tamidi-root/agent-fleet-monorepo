import { getAPI } from "@clairejs/client";

import { IMAGE_EXTENSIONS, MAX_IMAGE_BYTES, UploadApi } from "common";

export class UploadError extends Error {
    constructor(readonly reason: "type" | "size" | "failed") {
        super(reason);
    }
}

//-- Upload an image straight to storage (presigned PUT); returns the temporary key to send with the record,
//-- e.g. an agent's avatar. The record's save moves the file to its final place.
export async function uploadImage(file: File, onProgress?: (progress: number) => void) {
    const extension = file.name.split(".").pop()?.toLowerCase() || "";
    if (!IMAGE_EXTENSIONS.includes(extension) || !file.type.startsWith("image/")) {
        throw new UploadError("type");
    }
    if (file.size > MAX_IMAGE_BYTES) {
        throw new UploadError("size");
    }

    const target = (await getAPI(UploadApi).createImageUploads([extension]))?.files[0];
    if (!target) {
        throw new UploadError("failed");
    }

    await new Promise<void>((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open("PUT", target.putPresignedUrl);
        request.setRequestHeader("Content-Type", file.type);
        request.upload.onprogress = (event) => {
            if (event.lengthComputable) onProgress?.(event.loaded / event.total);
        };
        request.onload = () => (request.status >= 200 && request.status < 300 ? resolve() : reject(new UploadError("failed")));
        request.onerror = () => reject(new UploadError("failed"));
        request.send(file);
    });

    return target.objectKey;
}
