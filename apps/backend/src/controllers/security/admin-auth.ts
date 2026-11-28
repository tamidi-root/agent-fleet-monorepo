import { getServiceProvider } from "@clairejs/core";
import { type HttpRequest } from "@clairejs/server";

import { SessionService } from "../../services/session-service";

type AdminHandler = (req: HttpRequest, ...args: never[]) => unknown;

//-- Platform admin endpoints: only an admin session (signed in as SystemSetting.ADMIN_EMAIL) passes.
//-- The handler's first parameter must be the raw request (@Raw()).
export const AdminRequired = () => {
    return <T extends AdminHandler>(_target: object, _propertyKey: string, descriptor: TypedPropertyDescriptor<T>) => {
        const originalMethod = descriptor.value;

        if (!originalMethod) {
            throw new Error("@AdminRequired can only be applied to methods");
        }

        descriptor.value = function (this: unknown, req: HttpRequest, ...args: never[]) {
            getServiceProvider().getInjector().resolve(SessionService).getAdminFromRequest(req);
            return originalMethod.apply(this, [req, ...args]);
        } as T;
    };
};
