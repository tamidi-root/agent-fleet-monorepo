import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractHttpController, ApiResponse, Body, Controller, type HttpRequest, Post, Raw, ResponseBuilder } from "@clairejs/server";

import { CreateUploadsBody, CreateUploadsResponse } from "common";

import { SessionService } from "../services/session-service";
import { UploadService } from "../services/upload-service";

@Controller()
export class UploadController extends AbstractHttpController {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly sessionService: SessionService,
        private readonly uploadService: UploadService,
    ) {
        super(db);
    }

    //-- presigned PUT URLs for images (avatars); any signed-in console user or the platform admin
    @Post("/upload/images")
    @ApiResponse(CreateUploadsResponse)
    async createImageUploads(@Raw() req: HttpRequest, @Body() body: CreateUploadsBody) {
        this.sessionService.getPrincipalFromRequest(req);
        const response: CreateUploadsResponse = { files: await this.uploadService.createImageUploads(body.extensions.slice(0, 5)) };
        return ResponseBuilder.json(response).get();
    }
}
