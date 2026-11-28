import { Register } from "@clairejs/core";
import { AbstractFileService } from "@clairejs/server";
import crypto from "crypto";

import { IMAGE_EXTENSIONS } from "common";

import { Errors } from "../utils/errors";

export const TMP_PREFIX = "tmp/";
const TMP_KEY = /^tmp\/[0-9a-f-]{36}\.([a-z0-9]+)$/;

//-- Browser uploads go straight to storage: the API hands out a presigned PUT for a temporary key, the client
//-- uploads, then sends the key with the record it belongs to; the record's save moves it to its final place.
@Register()
export class UploadService {
    constructor(private readonly fileService: AbstractFileService) {}

    async createImageUploads(extensions: string[]) {
        return await Promise.all(
            extensions.map(async (input) => {
                const extension = input.trim().toLowerCase().replace(/^\./, "");
                if (!IMAGE_EXTENSIONS.includes(extension)) {
                    throw Errors.BAD_USER_INPUT(`Unsupported image type: ${input}`);
                }
                const { objectKey, putPresignedUrl } = await this.fileService.getUploadUrlForTempUri(
                    `${TMP_PREFIX}${crypto.randomUUID()}.${extension}`,
                );
                return { objectKey, putPresignedUrl };
            }),
        );
    }

    //-- move an uploaded temporary file to public/<folder>/; returns the stored key
    async publish(tmpKey: string, folder: string) {
        if (!TMP_KEY.test(tmpKey)) {
            throw Errors.BAD_USER_INPUT("Unknown upload");
        }
        const key = `public/${folder}/${tmpKey.slice(TMP_PREFIX.length)}`;
        await this.fileService.moveObject([{ fromURI: tmpKey, toURI: key }]);
        return key;
    }

    async remove(key?: string) {
        if (key) {
            await this.fileService.removeObject([key]).catch(() => undefined);
        }
    }

    async publicUrl(key?: string) {
        return key ? (await this.fileService.getAccessUrls([key], true))[0] : undefined;
    }

    async publicUrls(keys: (string | undefined)[]) {
        return await this.fileService.getAccessUrls(keys, true);
    }
}
