import {
    AbstractLogger,
    AbstractProvider,
    ConsoleLogMedium,
    DefaultLogger,
    getServiceProvider,
    LogContext,
    Provider,
} from "@clairejs/core";
import { AbstractDbAdapter, MongoDbAdapter } from "@clairejs/orm";
import { AbstractFileService, AbstractHttpRequestHandler, ClaireServer, LocalFileService, S3FileService } from "@clairejs/server";

import { config, env } from "./config/config";

import { AbstractIdentityService } from "./services/identity/abstract-identity-service";
import { GoogleIdentityService } from "./services/identity/google-identity-service";
import { GoogleTokenVerifier } from "./services/identity/google-token-verifier";

import "./controllers/_index";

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

//-- No socket manager yet: laptops and fleet-host will connect over wss.<domain> later (see lambda.entry.ts).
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
        return new ClaireServer(this.logger, this.httpHandler);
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
