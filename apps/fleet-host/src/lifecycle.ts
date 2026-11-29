import { HOST_ERRORS } from "common/host-protocol";

import { ApiError, type HostApi, isRetryable } from "./api.js";
import type { Logger } from "./log.js";
import type { ServiceManager } from "./service.js";
import type { InstanceState } from "./state.js";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

//-- Removes every trace of one computer from this machine. The state goes first (the `removed` marker last),
//-- then the service: a service that restarts and finds no state removes itself (see Runner). `self`: called
//-- from the computer's own service process.
export const cleanupLocal = (state: InstanceState, service: ServiceManager, self: boolean) => {
    if (!self) {
        service.stop(state.name);
    }
    state.remove();
    service.uninstall(state.name, self);
};

export interface RemovalDeps {
    api: HostApi;
    service: ServiceManager;
    log: Logger;
    sleep?: (ms: number) => Promise<void>;
    //-- how long to keep trying the acknowledgement before cleaning up anyway (the row then stays REMOVED until
    //-- the owner forgets it)
    ackForMs?: number;
}

//-- The platform said this computer was removed: mark it, acknowledge (REMOVED → DELETED), clean up. The
//-- marker is written first so a crash anywhere after it still ends in a cleanup.
export const handleRemoval = async (state: InstanceState, { api, service, log, sleep: wait = sleep, ackForMs = 5 * 60_000 }: RemovalDeps, self: boolean) => {
    state.markRemoved();
    if (!self) {
        service.stop(state.name);
    }

    const { computerId } = state.readConfig();
    const key = state.readKey();
    let waited = 0;
    let delay = 2_000;

    for (;;) {
        try {
            await api.acknowledgeRemoval(computerId, key);
            log.info("removal acknowledged");
            break;
        } catch (error) {
            if (error instanceof ApiError && error.errorName === HOST_ERRORS.UNKNOWN_COMPUTER) {
                log.info("the platform no longer knows this computer");
                break;
            }
            if (error instanceof ApiError && error.errorName === "BAD_USER_INPUT") {
                //-- not removed after all (a stale marker): keep running
                log.warn(`not removed: ${error.message}`);
                state.clearRemoved();
                return false;
            }
            if (!isRetryable(error) || waited + delay > ackForMs) {
                log.warn(`could not acknowledge the removal (${(error as Error).message}); cleaning up anyway`);
                break;
            }
            await wait(delay);
            waited += delay;
            delay = Math.min(delay * 2, 60_000);
        }
    }

    log.info("cleaning up");
    cleanupLocal(state, service, self);
    return true;
};
