import { describe, expect, it } from "vitest";

import { launchdLabel, launchdPlist, systemdTemplate, windowsTaskName, windowsTaskXml } from "../src/service";

describe("service definitions", () => {
    it("systemd: restarts after a crash, not after a clean exit", () => {
        const unit = systemdTemplate();
        expect(unit).toContain("ExecStart=/usr/local/bin/fleet-host run %i");
        expect(unit).toContain("Restart=on-failure");
        expect(unit).toContain("WantedBy=multi-user.target");
    });

    it("launchd: one job per computer, kept alive only after a failure", () => {
        const plist = launchdPlist("home-server-1", ["/usr/local/bin/fleet-host"], "/Library/Application Support/fleet-host/home-server-1/logs");
        expect(launchdLabel("home-server-1")).toBe("com.tamidi.fleet-host.home-server-1");
        expect(plist).toContain("<string>/usr/local/bin/fleet-host</string>\n        <string>run</string>\n        <string>home-server-1</string>");
        expect(plist).toMatch(/<key>SuccessfulExit<\/key>\s*<false\/>/);
        expect(plist).toContain("/Library/Application Support/fleet-host/home-server-1/logs/service.log");
    });

    it("Windows: a SYSTEM task at boot that restarts after a failure", () => {
        const task = windowsTaskXml("ws-1", ["C:\\Program Files\\fleet-host\\fleet-host.exe"]);
        expect(windowsTaskName("ws-1")).toBe("\\fleet-host\\ws-1");
        expect(task).toContain("<UserId>S-1-5-18</UserId>");
        expect(task).toContain("<Command>C:\\Program Files\\fleet-host\\fleet-host.exe</Command>");
        expect(task).toContain("<Arguments>run ws-1</Arguments>");
        expect(task).toContain("<RestartOnFailure>");
        expect(task).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
    });

    it("escapes arguments for XML", () => {
        expect(windowsTaskXml("ws-1", ["C:\\a&b\\node.exe", "C:\\x y\\index.js"])).toContain('<Arguments>&quot;C:\\x y\\index.js&quot; run ws-1</Arguments>');
    });
});
