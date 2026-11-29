import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";

export interface Logger {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
}

const MAX_BYTES = 5 * 1024 * 1024;

//-- An instance logs to files in its own directory (removed with it); only start and stop lines go to the
//-- console, which systemd / launchd keep.
export class FileLogger implements Logger {
    private readonly file: string;

    constructor(logDir: string) {
        mkdirSync(logDir, { recursive: true, mode: 0o700 });
        this.file = path.join(logDir, "fleet-host.log");
    }

    private write(level: string, message: string) {
        try {
            if (existsSync(this.file) && statSync(this.file).size > MAX_BYTES) {
                renameSync(this.file, `${this.file}.1`);
            }
            appendFileSync(this.file, `${new Date().toISOString()} ${level} ${message}\n`, { mode: 0o600 });
        } catch {
            //-- the directory is gone (cleanup): nothing left to log to
        }
    }

    info(message: string) {
        this.write("INFO", message);
    }

    warn(message: string) {
        this.write("WARN", message);
    }

    error(message: string) {
        this.write("ERROR", message);
    }
}

export const consoleLogger: Logger = {
    info: (message) => console.log(message),
    warn: (message) => console.warn(message),
    error: (message) => console.error(message),
};
