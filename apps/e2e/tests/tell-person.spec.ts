//-- A person is reached by who they are (tasks.tell_person, prefer_channel), and work a job takes on reports where the
//-- job's results go: the tenant owner tells Mina, a PM, to reach them on Slack, then sets a job whose run takes on a
//-- task. The task keeps the owner's Slack chat as where it reports (it once went to the console while the owner read
//-- Slack). There is no real Slack here: the owner's Slack direct chat is seeded in Mina's memory as where they last
//-- wrote, on an app she doesn't have, so the report is tried there and, refused, reaches the owner in the console.
//--
//-- Needs: the local backend (apps/backend, its .env) and console running, Docker, a runtime image built from this tree
//-- (FLEET_RUNTIME_IMAGE, default fleet-runtime:e2e), and a LiteLLM proxy (E2E_LITELLM_URL, E2E_LITELLM_KEY).
//-- E2E_LOGS: a folder the agent's log is kept in (mina.log), passed or not.
import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { agentLog, computers, removeAgent } from "../lib/fleet-host.mjs";
import { PROXY, PROXY_KEY, giveComputers, hire, inAgent, setUpCompany, tell } from "../lib/team";

const IMAGE = process.env.FLEET_RUNTIME_IMAGE || "fleet-runtime:e2e";
const AGENT_WORK_MS = 15 * 60 * 1000;
//-- the owner's Slack direct chat with Mina's bot, on an app she doesn't have (no real Slack in the e2e)
const DM = { channel: "D0E2EOWNER", threadTs: "1797000000.000100", connector: "e2e-slack-app" };

test.skip(!PROXY || !PROXY_KEY, "set E2E_LITELLM_URL and E2E_LITELLM_KEY");

const machines = computers(IMAGE);
const agents: [string, string][] = [];
test.afterAll(async ({}, info) => {
    for (const [agentId, name] of agents) {
        const log = agentLog(agentId);
        await info.attach(`${name}.log`, { body: log, contentType: "text/plain" });
        if (process.env.E2E_LOGS) writeFileSync(`${process.env.E2E_LOGS}/${name}.log`, log);
    }
    machines.stop();
    for (const [agentId] of agents) removeAgent(agentId);
});

//-- the chat the tenant owner prefers, as Mina's memory keeps it
const preferred = (mina: string) =>
    inAgent(
        mina,
        "import json; from agent_runtime import identity; from agent_runtime.memory import Memory; m = Memory('/fleet/memory.db'); " +
            "e = sorted(identity.owner_emails(m)); p = identity.person_of(m, e[0]) if e else None; " +
            "print(json.dumps(str(p.attrs.get('preferred_channel') or '') if p else ''))",
    ) as string;

//-- where Mina's tasks report when the task doesn't say (kept as a task is taken on)
const reportPlaces = (mina: string) =>
    inAgent(
        mina,
        "import json; from agent_runtime.memory import Memory; m = Memory('/fleet/memory.db'); " +
            "print(json.dumps([[k, json.loads(v)] for k, v in m.db.execute(\"select key, value from meta where key like 'report:%'\").fetchall()]))",
    ) as [string, { channel: string; place: typeof DM; conversation: string }][];

test("a task a job takes on reports where the job's results go, and the tenant owner's chat is kept", async ({ page }) => {
    await test.step("a company with a LiteLLM proxy and platform memory", () => setUpCompany(page, "tell", "E2E Tell"));

    const mina = await test.step("Mina, a PM, on a computer", async () => {
        const id = await hire(page, "/team/hire", "Mina", "careful", "Project manager");
        agents.push([id, "mina"]);
        await giveComputers(page, machines, [[id, "e2e-mina"]]);
        return id;
    });

    await test.step("the tenant owner asks to be reached on Slack: Mina keeps it", async () => {
        await tell(page, mina, "Mina", "Mina, from now on please reach me on Slack rather than here: your reports and questions too.");
        await expect(async () => expect(preferred(mina)).toBe("slack")).toPass({ timeout: AGENT_WORK_MS, intervals: [10_000] });
        //-- the turn logs its tools when it ends, after the channel is kept
        await expect(async () => expect(agentLog(mina)).toMatch(/tools called: .*prefer_channel/)).toPass({ timeout: AGENT_WORK_MS, intervals: [5_000] });
    });

    await test.step("the owner last wrote to her on Slack (seeded: no real Slack here)", async () => {
        //-- the agent may still be writing her memory after the turn: retry while it is locked
        await expect(async () => inAgent(mina, `import json; from agent_runtime.memory import Memory; m = Memory('/fleet/memory.db'); ` +
            `m.set_meta('reach:owner', json.dumps({'slack': ${JSON.stringify(DM)}, '_last': 'slack'})); print(json.dumps(True))`))
            .toPass({ timeout: 120_000, intervals: [5_000] });
    });

    const at = await test.step("the owner sets a job whose run takes on a task", async () => {
        const due = new Date(Date.now() + 4 * 60 * 1000);
        const hhmm = `${String(due.getUTCHours()).padStart(2, "0")}:${String(due.getUTCMinutes()).padStart(2, "0")}`;
        await tell(page, mina, "Mina",
            `Set a job for once today at ${hhmm} UTC (my time zone is UTC): take on a task to write a file haiku.txt with one haiku about ` +
            "rain, and hand it in to me. Then tell me on Slack it's done.");
        await expect(async () => expect(agentLog(mina)).toMatch(/job \w+ set from \w+: .* once/)).toPass({ timeout: AGENT_WORK_MS, intervals: [10_000] });
        return Date.now();
    });

    await test.step("the task keeps the owner's Slack chat as where it reports", async () => {
        await expect(async () => {
            const places = reportPlaces(mina);
            expect(places.length, JSON.stringify(places)).toBeGreaterThan(0);
            const [, kept] = places[0];
            expect(kept.channel).toBe("slack");
            expect(kept.place.channel).toBe(DM.channel);
            expect(kept.conversation).toMatch(/^job:/);
        }).toPass({ timeout: AGENT_WORK_MS, intervals: [15_000] });
        expect(agentLog(mina)).toMatch(/took on a request from job as task/);
    });

    await test.step("the hand-in is tried on Slack first and, refused there, reaches the owner in the console", async () => {
        await expect(async () => expect(agentLog(mina)).toMatch(/handed in task \w+/)).toPass({ timeout: AGENT_WORK_MS, intervals: [15_000] });
        const log = agentLog(mina);
        const handIn = log.slice(log.search(/handed in task \w+/));
        //-- the report went for the job's chat (a new message there), not straight to the console
        expect(handIn).toMatch(/slack: nothing was sent \(which Slack app/);
        //-- the job's own result: never lost when its chat refuses it
        expect(log).toMatch(/job \w+: not sent to slack .*; to the console instead/);
        //-- never the platform id written to Slack
        expect(log).not.toMatch(/channel_not_found/);
        expect(Date.now() - at).toBeLessThan(AGENT_WORK_MS * 2);
    });
});
