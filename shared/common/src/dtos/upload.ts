import { Data, DataType, ElementDto, Field } from "@clairejs/core";

export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

@Data()
export class CreateUploadsBody {
    @Field({ description: "File extensions, one upload per entry", isRequired: true, vectorProps: { elementDataType: DataType.STRING } })
    extensions!: string[];
}

@Data()
export class UploadTarget {
    @Field({ description: "Temporary key; send it with the record the file belongs to", isRequired: true })
    objectKey!: string;

    @Field({ description: "PUT the file here", isRequired: true })
    putPresignedUrl!: string;
}

@Data()
export class CreateUploadsResponse {
    @Field({ isRequired: true, ...ElementDto(UploadTarget), vectorProps: { elementDataType: DataType.OBJECT } })
    files!: UploadTarget[];
}
