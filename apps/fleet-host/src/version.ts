//-- Baked in by the build (scripts/build.mjs); "dev" when run from source.
declare const __FLEET_HOST_VERSION__: string | undefined;

export const VERSION = typeof __FLEET_HOST_VERSION__ === "string" ? __FLEET_HOST_VERSION__ : process.env.FLEET_HOST_VERSION || "0.1.0-dev";
