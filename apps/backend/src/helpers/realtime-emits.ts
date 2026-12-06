import { getServiceProvider } from "@clairejs/core";
import { HttpRequest } from "@clairejs/server";

import type { RealtimeEventType } from "common";

import { AgentWakeService } from "../services/realtime/agent-wake-service";
import { RealtimeEventService } from "../services/realtime/realtime-event-service";
import { SessionService } from "../services/session-service";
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

//-- A write that changes what agents get in their config (GET /agent-runtime/config; design/chat-socket-plan.md §12):
//-- once it succeeded and its transaction is committed (put it above @Transactional), the agents it touches are told on
//-- their wake socket to read their config now. "agent": the route's :id; "tenant": the company's agents (x-tenant-id);
//-- "caller": the calling agent's company, the caller left out (it made the change); "everyone": every agent (a platform
//-- skill). Best effort: the agents' config poll is the fallback.
export const SignalsConfig =
    (target: "agent" | "tenant" | "caller" | "everyone") =>
    (_target: object, _key: string | symbol, descriptor: PropertyDescriptor) => {
        const original: unknown = descriptor.value;
        if (typeof original !== "function") return;
        descriptor.value = async function (this: unknown, ...args: unknown[]) {
            const result: unknown = await original.apply(this, args);
            const req = args.find((arg): arg is HttpRequest => arg instanceof HttpRequest);
            const injector = getServiceProvider().getInjector();
            const wake = injector.resolve(AgentWakeService);
            if (target === "everyone") {
                await wake.configChanged({});
            } else if (target === "caller" && req) {
                const session = injector.resolve(SessionService).getAgentFromRequest(req);
                await wake.configChanged({ tenantId: session.tenantId, except: session.agentId });
            } else if (req) {
                const header = req.headers[TENANT_HEADER];
                const tenantId = Array.isArray(header) ? header[0] : header;
                const agentId = target === "agent" ? req.getParams<{ id?: string }>()?.id : undefined;
                if (agentId) await wake.configChanged({ agentIds: [agentId] });
                else if (tenantId && target === "tenant") await wake.configChanged({ tenantId });
            }
            return result;
        };
    };
