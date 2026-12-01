import { AbstractLogger, AbstractProvider, type IInit, Initable, Provider } from "@clairejs/core";
import {
    AbstractHttpRequestHandler,
    AbstractPrincipalResolver,
    AbstractRequestAuthorizer,
    AbstractServerSocketManager,
    AwsSocketManager,
    LocalSocketManager,
} from "@clairejs/server";
import assert from "assert";
import Redis from "ioredis";

import { config, env } from "../../config/config";
import { redisPrefix } from "../../helpers/redis-namespace";

//-- The console's sockets (as in myshop-v2): locally ClaireJS's LocalSocketManager on this process's HTTP server, on
//-- AWS its AwsSocketManager behind the WebSocket API (wss.<domain>, the same Lambda). Both keep the sockets and their
//-- channels in Redis under <ns>:sock:. Only registered when REDIS_SERVER is set: without it the console still works,
//-- it just doesn't update by itself.

//-- ioredis' keyPrefix doesn't apply to pub/sub channel names: the local manager's are spelled out under the namespace
class NamespacedLocalSocketManager extends LocalSocketManager {
    protected getUniqueDataChannelName(channel: string): string {
        return `${redisPrefix("sock")}CHANNEL_DATA:${channel}`;
    }

    protected getSocketChannelKeyPrefix(): string {
        return `${redisPrefix("sock")}SOCKET_CHANNEL:`;
    }
}

//-- decorated here so its constructor's types are emitted for the injector; registered as the provider only when enabled
@Initable()
export class SocketManagerProvider extends AbstractProvider<AbstractServerSocketManager> implements IInit {
    private readonly clients: Redis[] = [];

    constructor(
        private readonly logger: AbstractLogger,
        private readonly httpHandler: AbstractHttpRequestHandler,
        private readonly principalResolver: AbstractPrincipalResolver,
        private readonly requestAuthorizer: AbstractRequestAuthorizer,
    ) {
        super();
    }

    async init(): Promise<void> {}

    exit(): void {
        for (const client of this.clients) client.quit();
    }

    private client() {
        assert.ok(config.REDIS_SERVER, "Missing REDIS_SERVER config");
        const client = new Redis(config.REDIS_SERVER, { keyPrefix: redisPrefix("sock"), lazyConnect: false, maxRetriesPerRequest: 3 });
        this.clients.push(client);
        return client;
    }

    provide(): AbstractServerSocketManager {
        //-- only signed-in consoles connect: the access token is checked at the handshake
        const authenticationRequired = true;
        if (env === "local") {
            const send = this.client();
            return new NamespacedLocalSocketManager(
                authenticationRequired,
                send.duplicate(),
                send.duplicate(),
                send,
                this.logger,
                this.principalResolver,
                this.requestAuthorizer,
            );
        }

        assert.ok(config.SOCKET_DOMAIN_URL, "Missing SOCKET_DOMAIN_URL config");
        const region = process.env.AWS_REGION;
        assert.ok(region, "Missing AWS_REGION (Lambda reserved env)");
        return new AwsSocketManager(
            authenticationRequired,
            region,
            config.SOCKET_DOMAIN_URL,
            this.client(),
            this.httpHandler,
            this.principalResolver,
            this.requestAuthorizer,
            this.logger,
        );
    }
}

export const socketsEnabled = () => !!config.REDIS_SERVER;

if (socketsEnabled()) {
    Provider(AbstractServerSocketManager)(SocketManagerProvider);
}
