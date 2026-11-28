import { AbstractStorage, AbstractTokenManager, DefaultTokenManager } from "@clairejs/client";
import {
    AbstractLogger,
    AbstractProvider,
    ConsoleLogMedium,
    DefaultLogger,
    getServiceProvider,
    LogLevel,
    Provider,
} from "@clairejs/core";
import { ClaireApp } from "@clairejs/react";
import { LocalStorage, ReactWebRoutes } from "@clairejs/react-web";
import { createRoot } from "react-dom/client";

import "ui/base.css";

import "./helpers/http";
import "./helpers/errors";
import { applyTheme, getTheme } from "./helpers/preferences";
import { translations } from "./i18n";
import routes from "./routers";
import { DataStore } from "./store";

@Provider(AbstractLogger)
export class LoggerProvider extends AbstractProvider<AbstractLogger> {
    provide(): AbstractLogger {
        return new DefaultLogger(import.meta.env.DEV ? LogLevel.DEBUG : LogLevel.WARN, [new ConsoleLogMedium()]);
    }
}

@Provider(AbstractTokenManager)
export class TokenManagerProvider extends AbstractProvider<AbstractTokenManager> {
    constructor(private readonly storage: AbstractStorage) {
        super();
    }

    provide(): AbstractTokenManager {
        return new DefaultTokenManager(this.storage, "af.console.session");
    }
}

const bootstrap = async () => {
    const serviceProvider = getServiceProvider();
    serviceProvider.register(LocalStorage);
    await serviceProvider.getInjector().initInstances();
};

applyTheme(getTheme());

createRoot(document.getElementById("root")!).render(
    <ClaireApp bootstrap={bootstrap} stores={[DataStore]} translations={translations}>
        <ReactWebRoutes routeConfig={routes} />
    </ClaireApp>,
);
