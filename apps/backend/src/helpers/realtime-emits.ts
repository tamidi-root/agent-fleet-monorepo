import { getServiceProvider } from "@clairejs/core";
import { HttpRequest } from "@clairejs/server";

import type { RealtimeEventType } from "common";

import { RealtimeEventService } from "../services/realtime/realtime-event-service";
import { TENANT_HEADER } from "../services/tenant-service";

//-- A console write endpoint that tells the company's open consoles something changed. Put it above @Transactional:
//-- it runs once the endpoint succeeded and its transaction is committed. The company is the request's x-tenant-id;
//-- with `agent`, the agent is the route's :id.
export const Emits =
    (types: RealtimeEventType[], options?: { agent?: boolean }) =>
    (_target: object, _key: string | symbol, descriptor: PropertyDescriptor) => {
        const original: unknown = descriptor.value;
        if (typeof original !== "function") return;
        descriptor.value = async function (this: unknown, ...args: unknown[]) {
            const result: unknown = await original.apply(this, args);
            const req = args.find((arg): arg is HttpRequest => arg instanceof HttpRequest);
            const header = req?.headers[TENANT_HEADER];
            const tenantId = Array.isArray(header) ? header[0] : header;
            if (tenantId) {
                const agentId = options?.agent ? req?.getParams<{ id?: string }>()?.id : undefined;
                const realtime = getServiceProvider().getInjector().resolve(RealtimeEventService);
                for (const type of types) await realtime.publish(tenantId, type, { ...(agentId && { agentId }) });
            }
            return result;
        };
    };
