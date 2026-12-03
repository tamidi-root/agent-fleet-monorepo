import type { DtoFieldMetadata, DtoMetadata } from "@clairejs/core";

//-- Turns the DTO metadata the framework already holds for every endpoint into the JSON Schema an
//-- MCP tool declares. Decorator free and importing only types, so vitest can load it.
//--
//-- The mapping is deliberately conservative: anything the metadata does not describe becomes an
//-- unconstrained value rather than a guess.
//--
//-- Two directions, because they fail differently:
//--
//--   input   what the model may send. Every object is closed with additionalProperties: false so a
//--           model cannot invent fields the endpoint would silently drop; server-valued fields are
//--           left out, since the endpoint ignores them; a field is required only when the caller
//--           really has to send it, i.e. it is required AND has no default.
//--   output  what the endpoint returns. Kept open and keeps server-valued fields, because an MCP
//--           client validates structuredContent against it: a closed schema would reject every
//--           response that carries tenant_id, id or createdAt, which is every row. Only the top
//--           level is described; a nested object or a row inside `records` is a bare
//--           {"type":"object"}, since rows carry columns and expansions no DTO lists.

export interface JsonSchema {
    type?: string;
    description?: string;
    enum?: unknown[];
    default?: unknown;
    properties?: Record<string, JsonSchema>;
    required?: string[];
    items?: JsonSchema;
    additionalProperties?: boolean;
    minimum?: number;
    maximum?: number;
    exclusiveMinimum?: number;
    exclusiveMaximum?: number;
    minItems?: number;
    maxItems?: number;
    uniqueItems?: boolean;
}

export type SchemaDirection = "input" | "output";

//-- Nested DTOs are bounded twice: by depth, and by never re-entering a dto already on the path.
//-- The ORM's relation metadata (hasMany, expand) can point back at a parent.
const MAX_DEPTH = 4;

interface WalkState {
    direction: SchemaDirection;
    depth: number;
    //-- By identity, not by id. The DTOs the CRUD factory builds on the fly (the createMany body,
    //-- its `records` element) all carry id "", so an id-keyed check took a record dto for the body
    //-- it sits in and collapsed every `records` item to a bare {"type":"object"}.
    path: DtoMetadata[];
}

//-- Budgets for what every tools/list response repeats for every property. A description is a hint
//-- to the model, not documentation, and a long enum is better left to the endpoint's validator.
export const MAX_PROPERTY_DESCRIPTION = 120;
export const MAX_ENUM_VALUES = 30;

const shorten = (text: string): string => {
    if (text.length <= MAX_PROPERTY_DESCRIPTION) {
        return text;
    }
    const cut = text.slice(0, MAX_PROPERTY_DESCRIPTION - 1);
    const space = cut.lastIndexOf(" ");
    return `${(space > 60 ? cut.slice(0, space) : cut).replace(/[\s.,;:]+$/, "")}…`;
};

const withDescription = (schema: JsonSchema, description?: string): JsonSchema =>
    description ? { ...schema, description: shorten(description) } : schema;

const enumOf = (values?: readonly unknown[]): unknown[] | undefined =>
    values?.length && values.length <= MAX_ENUM_VALUES ? [...values] : undefined;

const isRequiredInput = (field: DtoFieldMetadata, direction: SchemaDirection): boolean =>
    !!field.isRequired && (direction === "output" || field.defaultValue === undefined);

const alreadyEntered = (dto: DtoMetadata, path: DtoMetadata[]): boolean =>
    path.some((entered) => entered === dto || (!!dto.id && entered.id === dto.id));

const objectSchema = (dto: DtoMetadata, state: WalkState): JsonSchema => {
    if (state.depth > MAX_DEPTH || alreadyEntered(dto, state.path)) {
        return { type: "object" };
    }

    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    const inner: WalkState = { ...state, depth: state.depth + 1, path: [...state.path, dto] };

    for (const field of dto.fields) {
        const schema = fieldSchema(field, inner);
        if (!schema) {
            continue;
        }
        properties[field.name] = schema;
        if (isRequiredInput(field, state.direction)) {
            required.push(field.name);
        }
    }

    const schema: JsonSchema =
        state.direction === "input"
            ? { type: "object", properties, additionalProperties: false }
            : { type: "object", properties };
    return required.length ? { ...schema, required } : schema;
};

const numberBounds = (field: DtoFieldMetadata): JsonSchema => {
    const range = field.rangeProps;
    if (!range) {
        return {};
    }

    const bounds: JsonSchema = {};
    if (range.min !== undefined) {
        if (range.minExclusive) {
            bounds.exclusiveMinimum = range.min;
        } else {
            bounds.minimum = range.min;
        }
    }
    if (range.max !== undefined) {
        if (range.maxExclusive) {
            bounds.exclusiveMaximum = range.max;
        } else {
            bounds.maximum = range.max;
        }
    }
    return bounds;
};

const arrayBounds = (field: DtoFieldMetadata): JsonSchema => {
    const vector = field.vectorProps;
    const bounds: JsonSchema = {};
    if (vector?.minLength) {
        bounds.minItems = vector.minLength;
    }
    if (vector?.maxLength) {
        bounds.maxItems = vector.maxLength;
    }
    //-- The validator's default is to allow duplicates; only an explicit false forbids them.
    if (vector?.allowDuplicated === false) {
        bounds.uniqueItems = true;
    }
    return bounds;
};

const withDefault = (schema: JsonSchema, field: DtoFieldMetadata): JsonSchema =>
    field.defaultValue !== undefined && typeof field.defaultValue !== "function"
        ? { ...schema, default: field.defaultValue }
        : schema;

const fieldSchema = (field: DtoFieldMetadata, state: WalkState): JsonSchema | undefined => {
    //-- Set by the server, never accepted from a client; the endpoint would ignore it anyway. It is
    //-- still part of what comes back, so an output schema keeps it.
    if (field.serverValue && state.direction === "input") {
        return undefined;
    }

    let schema: JsonSchema;

    switch (field.dataType as string) {
        case "string":
            schema = enumOf(field.enum) ? { type: "string", enum: enumOf(field.enum) } : { type: "string" };
            break;
        case "number": {
            schema = { type: field.floating ? "number" : "integer", ...numberBounds(field) };
            if (enumOf(field.enum)) {
                schema.enum = enumOf(field.enum);
            }
            const description = field.isTimestamp
                ? `${field.description || "Timestamp"} (Unix seconds)`
                : field.description;
            return withDefault(withDescription(schema, description), field);
        }
        case "boolean":
            schema = { type: "boolean" };
            break;
        case "array": {
            const element = field.vectorProps?.elementDataType as string | undefined;
            let items: JsonSchema = {};
            if (element === "object" && state.direction === "output") {
                items = { type: "object" };
            } else if (element === "object" && field.elementDto) {
                items = objectSchema(field.elementDto as DtoMetadata, state);
            } else if (element && element !== "object" && element !== "array") {
                //-- An array's element carries no `floating` flag, so a number element is not
                //-- known to be whole; "number" is the claim the metadata actually supports.
                items = { type: element };
            }
            const superSet = enumOf(field.vectorProps?.superSet);
            if (superSet) {
                items = { ...items, enum: superSet };
            }
            schema = { type: "array", items, ...arrayBounds(field) };
            break;
        }
        case "object":
            schema =
                field.elementDto && state.direction === "input"
                    ? objectSchema(field.elementDto as DtoMetadata, state)
                    : { type: "object" };
            break;
        default:
            schema = {};
    }

    return withDefault(withDescription(schema, field.description), field);
};

export const fieldToJsonSchema = (
    field: DtoFieldMetadata,
    direction: SchemaDirection = "input",
): JsonSchema | undefined => fieldSchema(field, { direction, depth: 0, path: [] });

export const dtoToJsonSchema = (dto: DtoMetadata, direction: SchemaDirection = "input"): JsonSchema =>
    objectSchema(dto, { direction, depth: 0, path: [] });

//-- Removes properties from a schema by dotted path, walking through array items transparently:
//-- "records.uuid" drops `uuid` from every item of `records`. For a field an endpoint accepts but a
//-- tool should not offer, typically one the server fills in for an agent. Returns a copy.
export const omitSchemaPaths = (schema: JsonSchema, paths: string[]): JsonSchema => {
    if (!paths.length) {
        return schema;
    }

    const byHead = new Map<string, string[]>();
    const dropped = new Set<string>();

    for (const path of paths) {
        const [head, ...rest] = path.split(".");
        if (!rest.length) {
            dropped.add(head);
        } else {
            byHead.set(head, [...(byHead.get(head) ?? []), rest.join(".")]);
        }
    }

    if (schema.type === "array" && schema.items) {
        return { ...schema, items: omitSchemaPaths(schema.items, paths) };
    }

    if (!schema.properties) {
        return schema;
    }

    const properties: Record<string, JsonSchema> = {};
    for (const [name, property] of Object.entries(schema.properties)) {
        if (dropped.has(name)) {
            continue;
        }
        const nested = byHead.get(name);
        properties[name] = nested ? omitSchemaPaths(property, nested) : property;
    }

    const next: JsonSchema = { ...schema, properties };
    const required = schema.required?.filter((name) => !dropped.has(name));
    if (required?.length) {
        next.required = required;
    } else {
        delete next.required;
    }
    return next;
};
