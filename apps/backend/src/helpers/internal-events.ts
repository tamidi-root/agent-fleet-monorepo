import { randomUUID } from "crypto";

//-- Events that reach the Lambda from AWS services (not API Gateway) are mapped to internal HTTP routes. The key
//-- is made per process and only the Lambda entry sets it, so a request from outside can't pass for one.
export const INTERNAL_EVENT_HEADER = "x-internal-event-key";
export const INTERNAL_EVENT_KEY = randomUUID();

export const MEMORY_STACK_EVENT_PATH = "/internal/memory-stack";
