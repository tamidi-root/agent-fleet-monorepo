import { describe, expect, it } from "vitest";

import type { DtoFieldMetadata, DtoMetadata } from "@clairejs/core";

import {
    MAX_ENUM_VALUES,
    MAX_PROPERTY_DESCRIPTION,
    dtoToJsonSchema,
    fieldToJsonSchema,
    omitSchemaPaths,
} from "../../src/mcp/json-schema";

//-- DataType's string values, spelled out so this test needs no runtime import of the framework.
const STRING = "string" as DtoFieldMetadata["dataType"];
const NUMBER = "number" as DtoFieldMetadata["dataType"];
const BOOLEAN = "boolean" as DtoFieldMetadata["dataType"];
const ARRAY = "array" as DtoFieldMetadata["dataType"];
const OBJECT = "object" as DtoFieldMetadata["dataType"];

const dto = (fields: DtoFieldMetadata[], id = "thing"): DtoMetadata => ({ id, fields });

describe("fieldToJsonSchema", () => {
    it("maps a string with description and enum", () => {
        expect(
            fieldToJsonSchema({ name: "status", dataType: STRING, description: "Status", enum: ["a", "b"] }),
        ).toEqual({
            type: "string",
            description: "Status",
            enum: ["a", "b"],
        });
    });

    it("maps an integer, a floating number and a timestamp", () => {
        expect(fieldToJsonSchema({ name: "n", dataType: NUMBER })).toEqual({ type: "integer" });
        expect(fieldToJsonSchema({ name: "n", dataType: NUMBER, floating: true })).toEqual({ type: "number" });
        expect(fieldToJsonSchema({ name: "at", dataType: NUMBER, isTimestamp: true, description: "When" })).toEqual({
            type: "integer",
            description: "When (Unix seconds)",
        });
    });

    it("maps a boolean", () => {
        expect(fieldToJsonSchema({ name: "b", dataType: BOOLEAN })).toEqual({ type: "boolean" });
    });

    it("maps arrays by element type, element dto, or unknown", () => {
        expect(fieldToJsonSchema({ name: "tags", dataType: ARRAY, vectorProps: { elementDataType: STRING } })).toEqual({
            type: "array",
            items: { type: "string" },
        });
        expect(
            fieldToJsonSchema({
                name: "rows",
                dataType: ARRAY,
                vectorProps: { elementDataType: OBJECT },
                elementDto: dto([{ name: "x", dataType: NUMBER, isRequired: true }], "row"),
            }),
        ).toEqual({
            type: "array",
            items: {
                type: "object",
                properties: { x: { type: "integer" } },
                required: ["x"],
                additionalProperties: false,
            },
        });
        expect(fieldToJsonSchema({ name: "any", dataType: ARRAY })).toEqual({ type: "array", items: {} });
    });

    it("maps a nested object and an opaque object", () => {
        expect(
            fieldToJsonSchema({
                name: "opts",
                dataType: OBJECT,
                elementDto: dto([{ name: "s", dataType: STRING }], "o"),
            }),
        ).toEqual({ type: "object", properties: { s: { type: "string" } }, additionalProperties: false });
        expect(fieldToJsonSchema({ name: "blob", dataType: OBJECT })).toEqual({ type: "object" });
    });

    it("omits server-valued fields", () => {
        expect(fieldToJsonSchema({ name: "tenant_id", dataType: STRING, serverValue: true })).toBeUndefined();
    });

    it("drops an empty description", () => {
        expect(fieldToJsonSchema({ name: "s", dataType: STRING, description: "" })).toEqual({ type: "string" });
    });
});

describe("dtoToJsonSchema", () => {
    it("builds an object with required fields and no additional properties", () => {
        expect(
            dtoToJsonSchema(
                dto([
                    { name: "code", dataType: STRING, isRequired: true },
                    { name: "name", dataType: STRING },
                    { name: "created_by", dataType: STRING, serverValue: true },
                ]),
            ),
        ).toEqual({
            type: "object",
            properties: { code: { type: "string" }, name: { type: "string" } },
            required: ["code"],
            additionalProperties: false,
        });
    });

    it("omits required when nothing is required", () => {
        expect(dtoToJsonSchema(dto([{ name: "name", dataType: STRING }]))).not.toHaveProperty("required");
    });

    it("stops recursing into a dto it has already entered", () => {
        const node: DtoMetadata = { id: "node", fields: [] };
        node.fields.push({ name: "child", dataType: OBJECT, elementDto: node });

        const schema = dtoToJsonSchema(node);

        expect(schema.properties?.child).toEqual({ type: "object" });
    });
});

//-- The shape @clairejs/core's dto-factory builds for POST /<model> (getCreateManyBodyValidator):
//-- an anonymous body dto whose `records` element is another anonymous dto. Both carry id "".
const crudCreateBody = (recordFields: DtoFieldMetadata[]): DtoMetadata => ({
    id: "",
    fields: [
        {
            name: "records",
            description: "Array of records to be created.",
            dataType: ARRAY,
            isRequired: true,
            vectorProps: { elementDataType: OBJECT, minLength: 0 },
            elementDto: { id: "", fields: recordFields },
        },
    ],
});

describe("CRUD record schemas", () => {
    const productRecord: DtoFieldMetadata[] = [
        { name: "uuid", dataType: STRING, isRequired: true },
        { name: "name", dataType: STRING, isRequired: true, description: "Display name" },
        { name: "unit", dataType: STRING, isRequired: true },
        { name: "unit_decimal", dataType: NUMBER, isRequired: true, description: "Decimal places" },
        { name: "description", dataType: STRING },
        { name: "status", dataType: STRING, enum: ["draft", "active", "disabled"], description: "Status" },
        { name: "grade", dataType: STRING, isRequired: true, defaultValue: "A" },
        { name: "last_metadata_update", dataType: NUMBER, isTimestamp: true, serverValue: true },
    ];

    it("describes each record of a createMany body, not a bare object", () => {
        //-- The regression: the record dto shares id "" with the body it sits in, and an id-keyed
        //-- cycle check read it as re-entry and returned {"type":"object"}.
        const schema = dtoToJsonSchema(crudCreateBody(productRecord));
        const items = schema.properties?.records.items;

        expect(items).toEqual({
            type: "object",
            properties: {
                uuid: { type: "string" },
                name: { type: "string", description: "Display name" },
                unit: { type: "string" },
                unit_decimal: { type: "integer", description: "Decimal places" },
                description: { type: "string" },
                status: { type: "string", enum: ["draft", "active", "disabled"], description: "Status" },
                grade: { type: "string", default: "A" },
            },
            required: ["uuid", "name", "unit", "unit_decimal"],
            additionalProperties: false,
        });
        expect(schema.required).toEqual(["records"]);
    });

    it("still stops at a real cycle between anonymous dtos", () => {
        const node: DtoMetadata = { id: "", fields: [] };
        node.fields.push({ name: "self", dataType: OBJECT, elementDto: node });

        expect(dtoToJsonSchema(node).properties?.self).toEqual({ type: "object" });
    });

    it("describes only the top level of an output, rows and nested objects stay bare", () => {
        const schema = dtoToJsonSchema(
            {
                id: "",
                fields: [
                    { name: "total", dataType: NUMBER, isRequired: true },
                    {
                        name: "records",
                        dataType: ARRAY,
                        isRequired: true,
                        vectorProps: { elementDataType: OBJECT },
                        elementDto: { id: "", fields: [{ name: "name", dataType: STRING, isRequired: true }] },
                    },
                    { name: "product", dataType: OBJECT, elementDto: dto([{ name: "x", dataType: STRING }]) },
                ],
            },
            "output",
        );

        expect(schema).toEqual({
            type: "object",
            properties: {
                total: { type: "integer" },
                records: { type: "array", items: { type: "object" } },
                product: { type: "object" },
            },
            required: ["total", "records"],
        });
    });

    it("keeps server values and leaves objects open in the output direction", () => {
        const schema = dtoToJsonSchema(
            dto([
                { name: "tenant_id", dataType: STRING, serverValue: true, isRequired: true },
                { name: "grade", dataType: STRING, isRequired: true, defaultValue: "A" },
            ]),
            "output",
        );

        expect(schema).toEqual({
            type: "object",
            properties: { tenant_id: { type: "string" }, grade: { type: "string", default: "A" } },
            required: ["tenant_id", "grade"],
        });
    });

    it("carries numeric ranges, array bounds and array value sets", () => {
        expect(fieldToJsonSchema({ name: "page", dataType: NUMBER, rangeProps: { min: 1 } })).toEqual({
            type: "integer",
            minimum: 1,
        });
        expect(
            fieldToJsonSchema({
                name: "status",
                dataType: ARRAY,
                vectorProps: {
                    elementDataType: STRING,
                    superSet: ["draft", "active"],
                    allowDuplicated: false,
                    minLength: 1,
                },
            }),
        ).toEqual({
            type: "array",
            items: { type: "string", enum: ["draft", "active"] },
            minItems: 1,
            uniqueItems: true,
        });
    });
});

describe("omitSchemaPaths", () => {
    const schema = dtoToJsonSchema(
        crudCreateBody([
            { name: "uuid", dataType: STRING, isRequired: true },
            { name: "name", dataType: STRING, isRequired: true },
        ]),
    );

    it("drops a field inside array items and from their required list", () => {
        const items = omitSchemaPaths(schema, ["records.uuid"]).properties?.records.items;

        expect(items?.properties).toEqual({ name: { type: "string" } });
        expect(items?.required).toEqual(["name"]);
    });

    it("drops a top-level field and leaves the input untouched", () => {
        const next = omitSchemaPaths(schema, ["records"]);

        expect(next.properties).toEqual({});
        expect(next).not.toHaveProperty("required");
        expect(schema.properties?.records.items?.properties).toHaveProperty("uuid");
    });
});

describe("tools/list budgets", () => {
    it("shortens a long property description at a word boundary", () => {
        const long =
            "Sort the dataset before getting result by order given in the array. " +
            "Field appears first in the array will be sorted first.";
        const description = fieldToJsonSchema({ name: "order", dataType: STRING, description: long })?.description;

        expect(long.length).toBeGreaterThan(MAX_PROPERTY_DESCRIPTION);
        expect(description?.length).toBeLessThanOrEqual(MAX_PROPERTY_DESCRIPTION);
        expect(description).toMatch(/^Sort the dataset .*\w…$/);
    });

    it("drops an enum longer than the budget", () => {
        const values = Array.from({ length: MAX_ENUM_VALUES + 1 }, (_, index) => `v${index}`);

        expect(fieldToJsonSchema({ name: "s", dataType: STRING, enum: values })).toEqual({ type: "string" });
        expect(
            fieldToJsonSchema({
                name: "p",
                dataType: ARRAY,
                vectorProps: { elementDataType: STRING, superSet: values },
            }),
        ).toEqual({ type: "array", items: { type: "string" } });
    });
});
