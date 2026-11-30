import { Data, DataType, ElementDto, Field } from "@clairejs/core";

import { ENVELOPE_VERSION } from "./envelope-core";

//-- The envelope as a DTO (validated on the API, stored as is); the functions live in ./envelope-core.
export * from "./envelope-core";

@Data()
export class EnvelopeWrap {
    @Field({ description: "Reader's key id", isRequired: true, textLength: 64 })
    to!: string;

    @Field({ description: "HPKE encapsulated key (base64url)", isRequired: true, textLength: 64 })
    enc!: string;

    @Field({ description: "The data key sealed to the reader (base64url)", isRequired: true, textLength: 128 })
    key!: string;
}

@Data()
export class Envelope {
    @Field({ isRequired: true, rangeProps: { min: ENVELOPE_VERSION, max: ENVELOPE_VERSION } })
    v!: number;

    @Field({ isRequired: true, ...ElementDto(EnvelopeWrap), vectorProps: { elementDataType: DataType.OBJECT, minLength: 1, maxLength: 64 } })
    wraps!: EnvelopeWrap[];

    @Field({ isRequired: true, textLength: 32 })
    nonce!: string;

    @Field({ description: "Ciphertext (base64url)", isRequired: true, textLength: 262144 })
    body!: string;

    @Field({ description: "Writer's key id", isRequired: true, textLength: 64 })
    by!: string;

    @Field({ description: "Writer's signature (base64url)", isRequired: true, textLength: 128 })
    sig!: string;
}

