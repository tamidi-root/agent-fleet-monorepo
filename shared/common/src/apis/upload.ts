import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { CreateUploadsResponse } from "../dtos/upload";

//-- Presigned uploads: PUT each file to its URL, then send its temporary key with the record it belongs to.
@Register()
export class UploadApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async createImageUploads(extensions: string[]) {
        return await this.http.post<CreateUploadsResponse>("/upload/images", { extensions });
    }
}
