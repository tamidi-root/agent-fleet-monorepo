import { randomBytes } from "node:crypto";

import { Redis } from "ioredis";

import { config } from "../config/config";
import { redisPrefix } from "../helpers/redis-namespace";
import { isPointer, MAX_RECEIVES, type QueueDriver, type QueuePointer, type ReceivedPointer } from "./agent-queue-service";

//-- The SQS contract on Redis, for local development and e2e: a ready list, an in-flight set scored by visibility
//-- deadline, receipt handles that change on every receive, receive counts, a dead-letter list after MAX_RECEIVES, and
//-- dedupe ids remembered for 5 minutes. (Not modelled: one message in flight per FIFO group.)
const DEDUPE_SECONDS = 300;
const POLL_MS = 250;

export class RedisQueueDriver implements QueueDriver {
    private readonly redis = new Redis(config.REDIS_SERVER || "redis://localhost:6379", { keyPrefix: redisPrefix("inbox", config.AGENT_QUEUE_PREFIX), lazyConnect: false });

    private keys(agentId: string) {
        return {
            ready: `${agentId}:ready`,
            inflight: `${agentId}:inflight`,
            body: `${agentId}:body`,
            receipt: `${agentId}:receipt`,
            count: `${agentId}:count`,
            dead: `${agentId}:dead`,
        };
    }

    async send(agentId: string, pointer: QueuePointer, _groupId: string, dedupeId: string) {
        if (!(await this.redis.set(`${agentId}:dedupe:${dedupeId}`, "1", "EX", DEDUPE_SECONDS, "NX"))) return;
        const id = randomBytes(12).toString("hex");
        const keys = this.keys(agentId);
        await this.redis.multi().hset(keys.body, id, JSON.stringify(pointer)).rpush(keys.ready, id).exec();
    }

    //-- in-flight items whose visibility ended go back to the front of the line (or to the dead letters)
    private async requeueExpired(agentId: string) {
        const keys = this.keys(agentId);
        const expired = await this.redis.zrangebyscore(keys.inflight, "-inf", Date.now());
        for (const id of expired) {
            if (!(await this.redis.zrem(keys.inflight, id))) continue;
            const count = Number((await this.redis.hget(keys.count, id)) || 0);
            await this.redis.hdel(keys.receipt, id);
            if (count >= MAX_RECEIVES) await this.redis.rpush(keys.dead, id);
            else await this.redis.lpush(keys.ready, id);
        }
    }

    async receive(agentId: string, max: number, waitSeconds: number, visibilitySeconds: number): Promise<ReceivedPointer[]> {
        const keys = this.keys(agentId);
        const until = Date.now() + waitSeconds * 1000;
        for (;;) {
            await this.requeueExpired(agentId);
            const received: ReceivedPointer[] = [];
            while (received.length < max) {
                const id = await this.redis.lpop(keys.ready);
                if (!id) break;
                const body = await this.redis.hget(keys.body, id);
                let pointer: unknown;
                try {
                    pointer = JSON.parse(body || "");
                } catch {
                    pointer = undefined;
                }
                if (!isPointer(pointer)) {
                    await this.redis.hdel(keys.body, id);
                    continue;
                }
                const receiptHandle = `${id}.${randomBytes(12).toString("hex")}`;
                const receiveCount = await this.redis.hincrby(keys.count, id, 1);
                await this.redis.multi().zadd(keys.inflight, Date.now() + visibilitySeconds * 1000, id).hset(keys.receipt, id, receiptHandle).exec();
                received.push({ ...pointer, receiptHandle, receiveCount });
            }
            if (received.length || Date.now() >= until) return received;
            await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        }
    }

    //-- only the latest receipt of an item still in flight counts (as with SQS, an old handle stops working)
    private async current(agentId: string, receiptHandle: string) {
        const id = receiptHandle.split(".")[0];
        const keys = this.keys(agentId);
        const [receipt, deadline] = await Promise.all([this.redis.hget(keys.receipt, id), this.redis.zscore(keys.inflight, id)]);
        return receipt === receiptHandle && deadline !== null ? id : undefined;
    }

    async extend(agentId: string, receiptHandle: string, visibilitySeconds: number) {
        const id = await this.current(agentId, receiptHandle);
        if (!id) throw new Error("The receipt handle has expired");
        await this.redis.zadd(this.keys(agentId).inflight, Date.now() + visibilitySeconds * 1000, id);
    }

    async delete(agentId: string, receiptHandle: string) {
        const id = await this.current(agentId, receiptHandle);
        if (!id) return;
        const keys = this.keys(agentId);
        await this.redis.multi().zrem(keys.inflight, id).hdel(keys.receipt, id).hdel(keys.body, id).hdel(keys.count, id).exec();
    }

    async remove(agentId: string) {
        await this.redis.del(...Object.values(this.keys(agentId)));
    }
}
