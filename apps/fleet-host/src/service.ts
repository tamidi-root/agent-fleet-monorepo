import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { currentOs, type Os, which } from "./platform.js";

export type ServiceStatus = "running" | "stopped" | "missing";

//-- Keeps `fleet-host run <name>` running for one computer: systemd on Linux, launchd on macOS, Task Scheduler
//-- on Windows. Restarts after a crash, not after a clean exit (a removed computer exits 0 and stays down).
export interface ServiceManager {
    readonly kind: string;
    //-- why this machine can't run the service, checked before a registration token is used up
    unavailable(): string | undefined;
    //-- create and start
    install(name: string, command: string[], logDir: string): void;
    stop(name: string): void;
    //-- remove every trace of the service. `self`: called from the service's own process, which must not be
    //-- stopped before it is done (on macOS unloading the job is the last step and ends the process).
    uninstall(name: string, self: boolean): void;
    status(name: string): ServiceStatus;
    //-- from the service's own process, right before it exits for a restart (on a new binary): makes sure it starts again
    restartSoon(name: string): void;
}

const exec = (command: string, args: string[]) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

const attempt = (command: string, args: string[]) => {
    try {
        return exec(command, args);
    } catch {
        return undefined;
    }
};

//-- systemd ---------------------------------------------------------------------------------------------------

const quoteSystemd = (arg: string) => (/[\s"\\]/.test(arg) ? `"${arg.replace(/(["\\])/g, "\\$1")}"` : arg);

export const DEFAULT_BINARY = "/usr/local/bin/fleet-host";

export const systemdTemplate = (binary = DEFAULT_BINARY) => `[Unit]
Description=fleet-host computer %i
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${quoteSystemd(binary)} run %i
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
`;

export class SystemdService implements ServiceManager {
    readonly kind = "systemd";

    constructor(private readonly unitDir = process.env.FLEET_HOST_SYSTEMD_DIR || "/etc/systemd/system") {}

    unavailable() {
        //-- /run/systemd/system exists only when systemd is the running init (not in most containers)
        return which("systemctl") && existsSync("/run/systemd/system") ? undefined : "fleet-host needs systemd to keep computers running, and systemd is not running here";
    }

    private unit(name: string) {
        return `fleet-host@${name}.service`;
    }

    private dropInDir(name: string) {
        return path.join(this.unitDir, `${this.unit(name)}.d`);
    }

    install(name: string, command: string[], _logDir: string) {
        const template = path.join(this.unitDir, "fleet-host@.service");
        if (!existsSync(template)) {
            writeFileSync(template, systemdTemplate());
        }
        //-- another binary than the installed one (running from source, a custom path): override ExecStart
        if (command.length !== 1 || command[0] !== DEFAULT_BINARY) {
            mkdirSync(this.dropInDir(name), { recursive: true });
            writeFileSync(path.join(this.dropInDir(name), "exec.conf"), `[Service]\nExecStart=\nExecStart=${[...command, "run", name].map(quoteSystemd).join(" ")}\n`);
        }
        exec("systemctl", ["daemon-reload"]);
        exec("systemctl", ["enable", "--now", this.unit(name)]);
    }

    stop(name: string) {
        attempt("systemctl", ["stop", this.unit(name)]);
    }

    uninstall(name: string, self: boolean) {
        //-- the service's own process is not stopped: it exits 0 when done, and Restart=on-failure leaves it down
        attempt("systemctl", self ? ["disable", this.unit(name)] : ["disable", "--now", this.unit(name)]);
        rmSync(this.dropInDir(name), { recursive: true, force: true });
        attempt("systemctl", ["daemon-reload"]);
        attempt("systemctl", ["reset-failed", this.unit(name)]);
    }

    //-- Restart=on-failure starts it again after the error exit
    restartSoon(): void {}

    status(name: string): ServiceStatus {
        const enabled = attempt("systemctl", ["is-enabled", this.unit(name)])?.trim();
        const active = attempt("systemctl", ["is-active", this.unit(name)])?.trim();
        if (active === "active") return "running";
        return enabled && enabled !== "disabled" ? "stopped" : "missing";
    }
}

//-- launchd ---------------------------------------------------------------------------------------------------

const xml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const launchdLabel = (name: string) => `com.tamidi.fleet-host.${name}`;

export const launchdPlist = (name: string, command: string[], logDir: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${xml(launchdLabel(name))}</string>
    <key>ProgramArguments</key>
    <array>
${[...command, "run", name].map((arg) => `        <string>${xml(arg)}</string>`).join("\n")}
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>ThrottleInterval</key>
    <integer>5</integer>
    <key>StandardOutPath</key>
    <string>${xml(path.join(logDir, "service.log"))}</string>
    <key>StandardErrorPath</key>
    <string>${xml(path.join(logDir, "service.log"))}</string>
</dict>
</plist>
`;

export class LaunchdService implements ServiceManager {
    readonly kind = "launchd";

    constructor(private readonly daemonDir = process.env.FLEET_HOST_LAUNCHD_DIR || "/Library/LaunchDaemons") {}

    unavailable() {
        return which("launchctl") ? undefined : "launchctl was not found";
    }

    private plist(name: string) {
        return path.join(this.daemonDir, `${launchdLabel(name)}.plist`);
    }

    install(name: string, command: string[], logDir: string) {
        writeFileSync(this.plist(name), launchdPlist(name, command, logDir), { mode: 0o644 });
        attempt("launchctl", ["bootout", `system/${launchdLabel(name)}`]);
        exec("launchctl", ["bootstrap", "system", this.plist(name)]);
    }

    stop(name: string) {
        attempt("launchctl", ["bootout", `system/${launchdLabel(name)}`]);
    }

    uninstall(name: string, self: boolean) {
        if (!self) {
            this.stop(name);
        }
        rmSync(this.plist(name), { force: true });
        //-- from the job itself this ends the process, so it comes last
        if (self) {
            this.stop(name);
        }
    }

    //-- KeepAlive (SuccessfulExit false) starts it again after the error exit
    restartSoon(): void {}

    status(name: string): ServiceStatus {
        const printed = attempt("launchctl", ["print", `system/${launchdLabel(name)}`]);
        if (printed === undefined) {
            return existsSync(this.plist(name)) ? "stopped" : "missing";
        }
        return /state = running/.test(printed) ? "running" : "stopped";
    }
}

//-- Windows Task Scheduler -------------------------------------------------------------------------------------

export const windowsTaskName = (name: string) => `\\fleet-host\\${name}`;

const quoteWindows = (arg: string) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg);

//-- runs as SYSTEM at boot, restarts after a failure, no time limit
export const windowsTaskXml = (name: string, command: string[]) => `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>fleet-host computer ${xml(name)}</Description>
  </RegistrationInfo>
  <Triggers>
    <BootTrigger>
      <Enabled>true</Enabled>
    </BootTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>S-1-5-18</UserId>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(command[0])}</Command>
      <Arguments>${xml([...command.slice(1), "run", name].map(quoteWindows).join(" "))}</Arguments>
    </Exec>
  </Actions>
</Task>
`;

export class WindowsTaskService implements ServiceManager {
    readonly kind = "task-scheduler";

    unavailable() {
        return which("schtasks") ? undefined : "schtasks (Task Scheduler) was not found";
    }

    install(name: string, command: string[], _logDir: string) {
        const file = path.join(os.tmpdir(), `fleet-host-${name}-${process.pid}.xml`);
        //-- schtasks reads UTF-16 LE with a BOM
        writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(windowsTaskXml(name, command), "utf16le")]));
        try {
            exec("schtasks", ["/Create", "/TN", windowsTaskName(name), "/XML", file, "/F"]);
        } finally {
            rmSync(file, { force: true });
        }
        exec("schtasks", ["/Run", "/TN", windowsTaskName(name)]);
    }

    stop(name: string) {
        attempt("schtasks", ["/End", "/TN", windowsTaskName(name)]);
    }

    uninstall(name: string, self: boolean) {
        //-- deleting the task does not end its running process, so the service can remove itself
        if (!self) {
            this.stop(name);
        }
        attempt("schtasks", ["/Delete", "/TN", windowsTaskName(name), "/F"]);
        //-- the \fleet-host folder goes with its last task (DeleteFolder fails while it still has tasks)
        attempt("powershell", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$s = New-Object -ComObject Schedule.Service; $s.Connect(); try { $s.GetFolder('\\').DeleteFolder('fleet-host', 0) } catch {}",
        ]);
    }

    //-- a task's own restart covers only a failed start: a detached helper starts it again once this process is gone
    restartSoon(name: string): void {
        const task = windowsTaskName(name).replace(/'/g, "''");
        spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Start-Sleep -Seconds 5; schtasks /Run /TN '${task}'`], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
        }).unref();
    }

    status(name: string): ServiceStatus {
        const row = attempt("schtasks", ["/Query", "/TN", windowsTaskName(name), "/FO", "CSV", "/NH"]);
        if (row === undefined) return "missing";
        return /"Running"/i.test(row) ? "running" : "stopped";
    }
}

export const serviceManager = (current: Os = currentOs()): ServiceManager => {
    switch (current) {
        case "linux":
            return new SystemdService();
        case "darwin":
            return new LaunchdService();
        case "win32":
            return new WindowsTaskService();
    }
};
