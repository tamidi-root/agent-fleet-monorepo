import { Data, Field } from "@clairejs/core";

@Data()
export class SuccessResponse {
    @Field({ isRequired: true })
    success!: boolean;
}
