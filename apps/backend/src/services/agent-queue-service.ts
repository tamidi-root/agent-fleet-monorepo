import { Register } from "@clairejs/core";
import {
    ChangeMessageVisibilityCommand,
    CreateQueueCommand,
    DeleteMessageCommand,
    DeleteQueueCommand,
    GetQueueAttributesCommand,
    GetQueueUrlCommand,
    ReceiveMessageCommand,
    SendMessageCommand,
    SQSClient,
} from "@aws-sdk/client-sqs";

import { AgentSignalKind, InboxItemKind } from "common";

import { config } from "../config/config";
import { AgentWakeService } from "./realtime/agent-wake-service";
import { RedisQueueDriver } from "./redis-queue-driver";

//-- One FIFO queue per agent plus a dead-letter queue (design/agent-runtime-design.md §2). Queues carry pointers only
//-- ({ kind, id }); the item itself is in the database. Agents never touch SQS: the backend receives, extends and deletes
//-- for them and keeps the receipt handles. Created on first use; deleted with the agent.

export interface QueuePointer {
    kind: InboxItemKind;
    id: string;
    //-- the InboxDelivery row it wakes the agent for (messages and reviews); tasks have none
    delivery?: string;
}

export interface ReceivedPointer extends QueuePointer {
    receiptHandle: string;
    receiveCount: number;
}

const RETENTION_SECONDS = 14 * 24 * 3600;
export const MAX_RECEIVES = 8;
const DEFAULT_VISIBILITY_SECONDS = 300;

export const isPointer = (value: unknown): value is QueuePointer =>
    !!value &&
    typeof value === "object" &&
    "kind" in value &&
    "id" in value &&
    Object.values(InboxItemKind).some((kind) => kind === value.kind) &&
    typeof value.id === "string";

export interface QueueDriver {
    send(agentId: string, pointer: QueuePointer, groupId: string, dedupeId: string): Promise<void>;
    receive(agentId: string, max: number, waitSeconds: number, visibilitySeconds: number): Promise<ReceivedPointer[]>;
    extend(agentId: string, receiptHandle: string, visibilitySeconds: number): Promise<void>;
    delete(agentId: string, receiptHandle: string): Promise<void>;
    remove(agentId: string): Promise<void>;
}

export class SqsQueueDriver implements QueueDriver {
    private readonly client = new SQSClient({
        region: config.SQS_REGION || process.env.AWS_REGION || "us-east-1",
        ...(config.SQS_ENDPOINT && {
            endpoint: config.SQS_ENDPOINT,
            credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID || "local", secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "local" },
        }),
    });
    private readonly urls = new Map<string, string>();

    queueName(agentId: string, deadLetter = false) {
        return `${config.AGENT_QUEUE_PREFIX}-${agentId}${deadLetter ? "-dlq" : ""}.fifo`;
    }

    private async existing(name: string) {
        try {
            return (await this.client.send(new GetQueueUrlCommand({ QueueName: name }))).QueueUrl;
        } catch (error) {
            if ((error as { name?: string }).name === "QueueDoesNotExist" || (error as { name?: string }).name === "AWS.SimpleQueueService.NonExistentQueue") return undefined;
            throw error;
        }
    }

    //-- the agent's queue, created with its dead-letter queue the first time
    async ensure(agentId: string) {
        const cached = this.urls.get(agentId);
        if (cached) return cached;

        let url = await this.existing(this.queueName(agentId));
        if (!url) {
            const deadLetter = await this.client.send(
                new CreateQueueCommand({ QueueName: this.queueName(agentId, true), Attributes: { FifoQueue: "true", MessageRetentionPeriod: String(RETENTION_SECONDS) } }),
            );
            const { Attributes } = await this.client.send(new GetQueueAttributesCommand({ QueueUrl: deadLetter.QueueUrl, AttributeNames: ["QueueArn"] }));
            const created = await this.client.send(
                new CreateQueueCommand({
                    QueueName: this.queueName(agentId),
                    Attributes: {
                        FifoQueue: "true",
                        VisibilityTimeout: String(DEFAULT_VISIBILITY_SECONDS),
                        MessageRetentionPeriod: String(RETENTION_SECONDS),
                        RedrivePolicy: JSON.stringify({ deadLetterTargetArn: Attributes?.QueueArn, maxReceiveCount: MAX_RECEIVES }),
                    },
                }),
            );
            url = created.QueueUrl;
        }
        if (!url) throw new Error(`No queue for agent ${agentId}`);
        this.urls.set(agentId, url);
        return url;
    }

    //-- groupId: one item in flight per group (a thread or a task); dedupeId: repeats within 5 minutes are dropped
    async send(agentId: string, pointer: QueuePointer, groupId: string, dedupeId: string) {
        await this.client.send(
            new SendMessageCommand({ QueueUrl: await this.ensure(agentId), MessageBody: JSON.stringify(pointer), MessageGroupId: groupId, MessageDeduplicationId: dedupeId }),
        );
    }

    async receive(agentId: string, max: number, waitSeconds: number, visibilitySeconds: number): Promise<ReceivedPointer[]> {
        const { Messages } = await this.client.send(
            new ReceiveMessageCommand({
                QueueUrl: await this.ensure(agentId),
                MaxNumberOfMessages: max,
                WaitTimeSeconds: waitSeconds,
                VisibilityTimeout: visibilitySeconds,
                MessageSystemAttributeNames: ["ApproximateReceiveCount"],
            }),
        );
        const received: ReceivedPointer[] = [];
        for (const message of Messages || []) {
            let pointer: unknown;
            try {
                pointer = JSON.parse(message.Body || "");
            } catch {
                pointer = undefined;
            }
            if (!message.ReceiptHandle) continue;
            if (!isPointer(pointer)) {
                //-- not ours: drop it rather than hand it out again and again
                await this.delete(agentId, message.ReceiptHandle);
                continue;
            }
            received.push({ ...pointer, receiptHandle: message.ReceiptHandle, receiveCount: Number(message.Attributes?.ApproximateReceiveCount || 1) });
        }
        return received;
    }

    async extend(agentId: string, receiptHandle: string, visibilitySeconds: number) {
        await this.client.send(new ChangeMessageVisibilityCommand({ QueueUrl: await this.ensure(agentId), ReceiptHandle: receiptHandle, VisibilityTimeout: visibilitySeconds }));
    }

    async delete(agentId: string, receiptHandle: string) {
        await this.client.send(new DeleteMessageCommand({ QueueUrl: await this.ensure(agentId), ReceiptHandle: receiptHandle }));
    }

    //-- the agent is deleted: both queues go
    async remove(agentId: string) {
        for (const name of [this.queueName(agentId), this.queueName(agentId, true)]) {
            const url = await this.existing(name);
            if (url) await this.client.send(new DeleteQueueCommand({ QueueUrl: url }));
        }
        this.urls.delete(agentId);
    }
}

//-- The inbox queues behind one interface: SQS on AWS, a Redis queue with the same contract locally and in e2e
//-- (QUEUE_DRIVER). Callers never see which.
@Register()
export class AgentQueueService implements QueueDriver {
    private readonly driver: QueueDriver = config.QUEUE_DRIVER === "redis" ? new RedisQueueDriver() : new SqsQueueDriver();

    constructor(private readonly wake: AgentWakeService) {}

    //-- the agent hears at once that something waits (its wake socket); its polling catches up on a signal lost
    async send(agentId: string, pointer: QueuePointer, groupId: string, dedupeId: string) {
        await this.driver.send(agentId, pointer, groupId, dedupeId);
        await this.wake.signal(agentId, AgentSignalKind.INBOX);
    }

    receive(agentId: string, max: number, waitSeconds: number, visibilitySeconds: number) {
        return this.driver.receive(agentId, max, waitSeconds, visibilitySeconds);
    }

    extend(agentId: string, receiptHandle: string, visibilitySeconds: number) {
        return this.driver.extend(agentId, receiptHandle, visibilitySeconds);
    }

    delete(agentId: string, receiptHandle: string) {
        return this.driver.delete(agentId, receiptHandle);
    }

    remove(agentId: string) {
        return this.driver.remove(agentId);
    }
}
