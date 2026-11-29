//-- The platform ⇄ fleet-host protocol (docs/computer-registration.md §7–§9). No decorators or framework
//-- imports here: fleet-host bundles this file on its own (`common/host-protocol`).

//-- Computer names: lowercase letters, digits and hyphens. The name is also the local service name
//-- (fleet-host@<name>), so at most 26 characters.
export const COMPUTER_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,24}[a-z0-9])?$/;

//-- Registration tokens: flreg_ + 32 hex characters, single use, valid for 24 hours.
export const REGISTRATION_TOKEN_PREFIX = "flreg_";
export const REGISTRATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

//-- Signed messages. The prefix keeps a signature for one purpose from being replayed for another.
export const HOST_SESSION_MESSAGE = (computerId: string, ts: number) => `fleet-host-session.${computerId}.${ts}`;
export const HOST_REMOVED_ACK_MESSAGE = (computerId: string, ts: number) => `fleet-host-removed-ack.${computerId}.${ts}`;

//-- Signed timestamps must be this close to the server's clock.
export const HOST_SIGNATURE_WINDOW_MS = 60_000;

//-- fleet-host sends a heartbeat this often; the sweeper marks a computer OFFLINE after HOST_OFFLINE_AFTER_MS.
export const HOST_HEARTBEAT_MS = 30_000;
export const HOST_OFFLINE_AFTER_MS = 90_000;

//-- Older fleet-host versions are told to reinstall.
export const FLEET_HOST_MIN_VERSION = "0.1.0";

//-- Error names fleet-host reacts to.
export const HOST_ERRORS = {
    TOKEN_INVALID: "TOKEN_INVALID",
    UNKNOWN_COMPUTER: "UNKNOWN_COMPUTER",
    FLEET_HOST_OUTDATED: "FLEET_HOST_OUTDATED",
    COMPUTER_IN_USE: "COMPUTER_IN_USE",
} as const;
