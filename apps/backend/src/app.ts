import {
    AbstractLogger,
    AbstractProvider,
    ConsoleLogMedium,
    DefaultLogger,
    getServiceProvider,
    type IInit,
    Initable,
    LogContext,
    Provider,
} from "@clairejs/core";
import { AbstractDbAdapter, MongoDbAdapter } from "@clairejs/orm";
import {
    AbstractFileService,
    AbstractHttpRequestHandler,
    AbstractJobScheduler,
    AbstractServerSocketManager,
    AwsJobScheduler,
    ClaireServer,
    LocalFileService,
    LocalJobScheduler,
    S3FileService,
} from "@clairejs/server";
import assert from "assert";
import Redis from "ioredis";

import { config, env } from "./config/config";
import { redisPrefix } from "./helpers/redis-namespace";
import { CronJobRepo } from "./services/job-repo";

import { AbstractIdentityService } from "./services/identity/abstract-identity-service";
import { GoogleIdentityService } from "./services/identity/google-identity-service";
import { GoogleTokenVerifier } from "./services/identity/google-token-verifier";

import "./controllers/_index";
import "./services/realtime/socket-manager-provider";


@Provider(AbstractLogger, "transient")
export class LoggerProvider extends AbstractProvider<AbstractLogger> {
    protected readonly media = [new ConsoleLogMedium()];

    provide(): AbstractLogger {
        return new DefaultLogger(config.LOG_LEVEL, this.media);
    }
}

@Provider(MongoDbAdapter)
@LogContext("DB")
export class DatabaseAdapterProvider extends AbstractProvider<MongoDbAdapter> {
    constructor(protected readonly logger: AbstractLogger) {
        super();
    }

    provide(): MongoDbAdapter {
        return new MongoDbAdapter({
            connectionString: config.DB_CONNECTION,
            logger: this.logger,
            debug: env === "local",
            retryConfig: {
                maxRetryCount: 3,
                retryMs: (retryCount) => 1000 * retryCount,
            },
        });
    }
}

@Provider(AbstractIdentityService)
export class IdentityServiceProvider extends AbstractProvider<AbstractIdentityService> {
    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly googleTokenVerifier: GoogleTokenVerifier,
    ) {
        super();
    }

    provide(): AbstractIdentityService {
        return new GoogleIdentityService(this.db, this.googleTokenVerifier);
    }
}

//-- Uploads: S3 objects under assets/ (static.<domain> serves assets/public/* without signing). Locally, the
//-- ClaireJS file server (`yarn file`).
@Provider(AbstractFileService)
export class FileServiceProvider extends AbstractProvider<AbstractFileService> {
    constructor(protected readonly logger: AbstractLogger) {
        super();
    }

    provide(): AbstractFileService {
        if (env === "local") {
            return new LocalFileService(config.FILE_SERVER_URL || "http://localhost:2001");
        }

        return new S3FileService(
            {
                S3_BUCKET_NAME: config.S3_BUCKET_NAME,
                S3_BUCKET_REGION: config.S3_BUCKET_REGION,
                S3_OBJECT_KEY_PREFIX: "assets",
                PRESIGNED_URL_EXPIRATION_S: Number(config.PRESIGNED_URL_EXPIRATION_S),
                CLOUD_FRONT_PUBLIC_DOMAIN: config.CLOUD_FRONT_PUBLIC_DOMAIN,
                //-- public files only for now: no signed CloudFront URLs
                CLOUD_FRONT_PUBLIC_KEY_ID: "",
                CLOUD_FRONT_PRIVATE_KEY: "",
            },
            this.logger,
        );
    }
}

//-- Scheduled jobs (as in myshop-v2). Locally a scheduler on this process, coordinated through Redis; on AWS,
//-- EventBridge Scheduler schedules that invoke the API Lambda (role from the cdk JobSchedulerStack; the Lambda
//-- gets the ARNs and namespace as environment variables).
@LogContext("JobScheduler")
@Provider(AbstractJobScheduler)
@Initable()
export class JobSchedulerProvider extends AbstractProvider<AbstractJobScheduler> implements IInit {
    private redisClient?: Redis;
    private subscribeClient?: Redis;

    constructor(
        protected readonly logger: AbstractLogger,
        protected readonly db: AbstractDbAdapter,
        protected readonly cronJobRepo: CronJobRepo,
    ) {
        super();
    }

    async init() {}

    exit() {
        this.subscribeClient?.quit();
        this.redisClient?.quit();
    }

    provide(): AbstractJobScheduler {
        if (env === "local") {
            assert.ok(config.REDIS_SERVER, "Missing REDIS_SERVER config");
            this.redisClient = new Redis(config.REDIS_SERVER, { keyPrefix: redisPrefix("jobs"), lazyConnect: true });
            this.subscribeClient = this.redisClient.duplicate();

            return new LocalJobScheduler(
                this.logger,
                this.db,
                this.redisClient,
                this.subscribeClient,
                this.cronJobRepo,
                //-- keys, under the client's prefix
                "lock",
                "hold",
                //-- a pub/sub channel: ioredis doesn't prefix those
                `${redisPrefix("jobs")}multi`,
            );
        }

        assert.ok(config.API_LAMBDA_FUNCTION_ARN, "Missing API_LAMBDA_FUNCTION_ARN config");
        assert.ok(config.SCHEDULER_LAMBDA_FUNCTION_ROLE_ARN, "Missing SCHEDULER_LAMBDA_FUNCTION_ROLE_ARN config");
        assert.ok(config.JOB_NAMESPACE, "Missing JOB_NAMESPACE config");

        return new AwsJobScheduler(
            this.logger,
            this.db,
            this.cronJobRepo,
            config.API_LAMBDA_FUNCTION_ARN,
            config.SCHEDULER_LAMBDA_FUNCTION_ROLE_ARN,
            config.JOB_NAMESPACE,
        );
    }
}

//-- The console's sockets when REDIS_SERVER is set (services/realtime/socket-manager-provider.ts).
@Provider(ClaireServer)
@LogContext("ClaireServer")
export class ServerProvider extends AbstractProvider<ClaireServer> {
    constructor(
        protected readonly logger: AbstractLogger,
        protected readonly httpHandler: AbstractHttpRequestHandler,
    ) {
        super();
    }

    provide(): ClaireServer {
        return new ClaireServer(this.logger, this.httpHandler, getServiceProvider().getInjector().resolveOptional(AbstractServerSocketManager));
    }
}

export const serverFactory = async () => {
    const injector = getServiceProvider().getInjector();
    const httpHandler = injector.resolve(AbstractHttpRequestHandler);
    const server = injector.resolve(ClaireServer);

    //-- browsers send the bearer token and x-tenant-id; no cookies
    httpHandler.corsConfig = {
        ...httpHandler.corsConfig,
        origins: "*",
        methods: "*",
        headers: "*",
    };

    await injector.initInstances();

    return server;
};
