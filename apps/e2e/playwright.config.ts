import { defineConfig } from "@playwright/test";

type BrowserName = "chromium" | "webkit" | "firefox";

//-- One person's whole journey with real agents: minutes of model work, so one worker, long timeouts, and the
//-- trace kept for a failure.
export default defineConfig({
    testDir: "tests",
    timeout: 60 * 60 * 1000,
    expect: { timeout: 30_000 },
    workers: 1,
    reporter: [["list"], ["html", { open: "never" }]],
    use: {
        //-- E2E_BROWSER=webkit runs the mobile specs in the engine iPhone Safari uses
        browserName: (process.env.E2E_BROWSER as BrowserName | undefined) || "chromium",
        baseURL: process.env.E2E_CONSOLE_URL || "http://localhost:5173",
        viewport: { width: 1400, height: 1000 },
        actionTimeout: 30_000,
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
    },
});
