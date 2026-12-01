import { createHmac, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

//-- Shared by the e2e tests and local probes. Needs support/fake-google.mjs running on :4999 and the
//-- backend started with GOOGLE_JWKS_URL=http://localhost:4999/certs.
export const FAKE_GOOGLE = process.env.FAKE_GOOGLE_URL || "http://localhost:4999";

//-- serve the fake Google Identity Services script instead of Google's
export async function routeGoogle(page) {
    const body = await (await fetch(`${FAKE_GOOGLE}/gsi/client`)).text();
    await page.route("https://accounts.google.com/gsi/client", (route) =>
        route.fulfill({ status: 200, contentType: "application/javascript", body }),
    );
}

//-- Recovery codes of the companies the tests set up, by owner email: every test runs in a fresh browser, so each
//-- sign-in unlocks the company key again (a file, so spec files share it).
const CODES = join(tmpdir(), "af-e2e-recovery-codes.json");
const codes = () => (existsSync(CODES) ? JSON.parse(readFileSync(CODES, "utf8")) : {});
export function rememberRecoveryCode(email, code) {
    writeFileSync(CODES, JSON.stringify({ ...codes(), [email]: code }));
}
export function recoveryCode(email) {
    return codes()[email];
}

//-- sign in to the console at `consoleUrl` as `email` through the real UI flow; a company with a key is unlocked
//-- with the recovery code saved when it was set up (pass `unlock: false` to stop at the unlock screen)
export async function signInConsole(page, consoleUrl, email, { unlock = true } = {}) {
    await routeGoogle(page);
    await page.goto(`${consoleUrl}/login`);
    await page.evaluate((value) => localStorage.setItem("e2e.googleEmail", value), email);
    await page.reload();
    await page.locator("[data-testid=google-button]").click();

    const code = recoveryCode(email);
    if (!unlock || !code) return;
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));
    if (new URL(page.url()).pathname.startsWith("/welcome")) return;
    const screen = page.locator("#u-code").or(page.locator(".af-nav"));
    await screen.first().waitFor();
    if (await page.locator("#u-code").isVisible()) {
        await unlockWithCode(page, code);
    }
}

export async function unlockWithCode(page, code) {
    await page.fill("#u-code", code);
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
    await page.locator(".af-nav").waitFor();
}

//-- the key step at the end of onboarding, with the recovery code only; returns the code
export async function setUpKeyWithCode(page, email) {
    await page.waitForURL("**/welcome/key");
    await page.getByRole("button", { name: "Use a recovery code only" }).click();
    const code = (await page.getByTestId("recovery-code").textContent()).trim();
    rememberRecoveryCode(email, code);
    await page.fill("#k-tail", code.slice(-4));
    await page.getByRole("button", { name: "Finish setup →" }).click();
    await page.waitForURL("**/company");
    return code;
}

//-- sign in and create a company through onboarding (domain must have MX records), key included
export async function signInWithNewCompany(page, consoleUrl, { email, company = "Your Company", domain = "tamidi.com" }) {
    await signInConsole(page, consoleUrl, email);
    await page.waitForURL("**/welcome");
    await page.fill("#tn", company);
    await page.fill("#dm", domain);
    await page.getByRole("button", { name: "Check DNS" }).click();
    await page.locator(".res").waitFor();
    await page.locator("input.cb").check();
    await page.getByRole("button", { name: "Continue →" }).click();
    return await setUpKeyWithCode(page, email);
}

//-- an ID token for API-level tests
export async function googleIdToken(email) {
    const res = await fetch(`${FAKE_GOOGLE}/token?email=${encodeURIComponent(email)}`);
    return (await res.json()).credential;
}

//-- A console session for API calls on the owner's first company: { headers } with the token and x-tenant-id
export async function consoleApi(apiUrl, email) {
    const session = await (
        await fetch(`${apiUrl}/session`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ provider: "GOOGLE", data: [await googleIdToken(email)] }),
        })
    ).json();
    const token = session.accessToken.token;
    const me = await (await fetch(`${apiUrl}/user/current`, { headers: { authorization: token } })).json();
    return { headers: { authorization: token, "x-tenant-id": me.companies[0].id, "content-type": "application/json" } };
}

//-- the stand-in computers' private keys, by computer id: the sign-in key, and the X25519 key agent keys are sealed to
const computerKeys = new Map();
const computerEncryptionKeys = new Map();

//-- what fleet-host does at registration: its X25519 key, proven with the secret from the register command
const encryptionKeyWithProof = (secret, computerId) => {
    const { publicKey, privateKey } = generateKeyPairSync("x25519");
    const raw = publicKey.export({ format: "jwk" }).x;
    const proof = createHmac("sha256", secret).update(["agent-fleet/v1/computer-key", computerId, raw].join("\n")).digest("base64url");
    return { raw, proof, privateKey };
};

const FACTS = { version: "0.1.0", kind: "DOCKER", os: "Ubuntu 24.04", arch: "x64", cores: 4, memoryGb: 16, diskTotalGb: 200, containerRuntime: "docker" };

const registerAs = async (apiUrl, name, token, computerId, secret) => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const encryption = encryptionKeyWithProof(secret, computerId);
    const registered = await fetch(`${apiUrl}/host/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"), encryptionPublicKey: encryption.raw, encryptionKeyProof: encryption.proof, ...FACTS }),
    });
    if (!registered.ok) throw new Error(`register ${name}: ${registered.status} ${await registered.text()}`);
    const body = await registered.json();
    computerKeys.set(body.computerId, privateKey);
    computerEncryptionKeys.set(body.computerId, encryption.privateKey);
    return body.computerId;
};

//-- a computer added through the API and registered by a stand-in fleet-host. Its secret is made here (the console
//-- never saw it), so the owner's browser can't pin its key: enough for tests that don't use agent keys.
export async function registerComputer(apiUrl, email, name) {
    const { headers } = await consoleApi(apiUrl, email);
    const added = await (await fetch(`${apiUrl}/company-settings/computers`, { method: "POST", headers, body: JSON.stringify({ name }) })).json();
    return await registerAs(apiUrl, name, added.token, added.computer.id, randomBytes(32));
}

//-- a computer added in the console: registered from the command it shows, as fleet-host does (the token and the
//-- one-time secret), so the console can pin its key and seal agent keys to it
export async function registerFromCommand(apiUrl, command) {
    const token = command.match(/--token (\S+)/)?.[1];
    const secret = command.match(/--secret ([0-9a-f]{64})/)?.[1];
    if (!token || !secret) throw new Error(`not a register command: ${command}`);
    const preview = await (await fetch(`${apiUrl}/host/register/preview`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })).json();
    return await registerAs(apiUrl, preview.name, token, preview.computerId, Buffer.from(secret, "hex"));
}

//-- the stand-in fleet-host's X25519 private key (a node KeyObject), to open the agent keys sealed to its computer
export const computerEncryptionKey = (computerId) => computerEncryptionKeys.get(computerId);

//-- sign in as the stand-in fleet-host of a computer from registerComputer: { accessToken, tenantKey }
export async function hostSession(apiUrl, computerId) {
    const ts = Date.now();
    const signature = sign(null, Buffer.from(`fleet-host-session.${computerId}.${ts}`), computerKeys.get(computerId)).toString("base64");
    const response = await fetch(`${apiUrl}/host/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ computerId, ts, signature, version: "0.1.0" }),
    });
    if (!response.ok) throw new Error(`host session: ${response.status} ${await response.text()}`);
    return await response.json();
}

//-- The company setup an agent needs before it can be hired: an AI provider, platform memory storage and (unless the
//-- test registers its own) a computer. The provider is a LiteLLM proxy URL: a provider key is a secret card that only
//-- the owner's browser can seal.
export async function completeSetup(apiUrl, email, { computer = true } = {}) {
    const { headers } = await consoleApi(apiUrl, email);
    const calls = [
        fetch(`${apiUrl}/company-settings/ai-providers/LITELLM`, { method: "PUT", headers, body: JSON.stringify({ baseUrl: "http://litellm.e2e.internal:4000" }) }),
        fetch(`${apiUrl}/company-settings/memory`, { method: "PUT", headers, body: JSON.stringify({ provider: "PLATFORM" }) }),
    ];
    for (const response of await Promise.all(calls)) {
        if (!response.ok) throw new Error(`setup: ${response.status} ${await response.text()}`);
    }
    if (computer) await registerComputer(apiUrl, email, "setup-server");
}
