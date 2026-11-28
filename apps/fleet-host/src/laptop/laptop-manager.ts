//-- One implementation per target behind a common interface (design notes §6).
//-- A laptop is one long-lived container per agent with a persistent volume.
export interface Laptop {
    agentId: string;
    containerId: string;
    volume: string;
}

export interface LaptopManager {
    provision(agentId: string): Promise<Laptop>;
    ensureRunning(agentId: string): Promise<void>;
    stop(agentId: string): Promise<void>; //-- volume kept
    replace(agentId: string): Promise<Laptop>; //-- new container, same volume, restore from storage
}
