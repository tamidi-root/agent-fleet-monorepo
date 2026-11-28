import { AbstractErrorHandler } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { notify } from "./notify";

interface ApiError {
    name?: string;
    message?: string;
}

const toApiError = (err: unknown): ApiError => {
    if (err && typeof err === "object") {
        const candidate = err as { reason?: unknown; response?: { data?: unknown } };
        const inner = candidate.response?.data ?? candidate.reason ?? err;
        if (inner && typeof inner === "object") {
            return inner as ApiError;
        }
    }
    return { message: String(err) };
};

//-- Unhandled errors (rejected promises, render errors) end up here.
@Register()
export class ErrorHandler extends AbstractErrorHandler {
    async handle(err: unknown) {
        const { name, message } = toApiError(err);
        notify({ message: message && message !== name ? message : name || "Something went wrong", kind: "error" });
    }
}
