import { config, env } from "../config/config";

//-- Every Redis key of agent-fleet is under one namespace, so it can share a server (the owner's) with other apps,
//-- and staging, production, local and e2e never meet:
//--   <ns>:sock:     ClaireJS's socket manager (__SOCKET_INFO__, CHANNEL:<channel>; locally its pub/sub channels too)
//--   <ns>:who:      our index of each user's open sockets (who:<userId>)
//--   <ns>:jobs:     the local job scheduler
//--   <ns>:inbox:    the agent inboxes when the queue driver is Redis (local and e2e)
export const redisNamespace = () => config.REDIS_NAMESPACE || `agent-fleet:${env}`;

//-- a client's keyPrefix (ioredis doesn't apply it to pub/sub channel names: those are spelled out in full)
export const redisPrefix = (area: "sock" | "who" | "jobs" | "inbox", sub?: string) => `${redisNamespace()}:${area}:${sub ? `${sub}:` : ""}`;
