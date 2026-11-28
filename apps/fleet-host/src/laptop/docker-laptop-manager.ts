import type { Laptop, LaptopManager } from "./laptop-manager.js";

//-- Local Docker target. Not implemented yet.
export class DockerLaptopManager implements LaptopManager {
    async provision(agentId: string): Promise<Laptop> {
        throw new Error(`provision(${agentId}): not implemented`);
    }

    async ensureRunning(agentId: string): Promise<void> {
        throw new Error(`ensureRunning(${agentId}): not implemented`);
    }

    async stop(agentId: string): Promise<void> {
        throw new Error(`stop(${agentId}): not implemented`);
    }

    async replace(agentId: string): Promise<Laptop> {
        throw new Error(`replace(${agentId}): not implemented`);
    }
}
