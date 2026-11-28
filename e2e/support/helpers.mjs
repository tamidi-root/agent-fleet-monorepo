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

//-- sign in to the console at `consoleUrl` as `email` through the real UI flow
export async function signInConsole(page, consoleUrl, email) {
    await routeGoogle(page);
    await page.goto(`${consoleUrl}/login`);
    await page.evaluate((value) => localStorage.setItem("e2e.googleEmail", value), email);
    await page.reload();
    await page.locator("[data-testid=google-button]").click();
}

//-- sign in and create a company through onboarding (domain must have MX records)
export async function signInWithNewCompany(page, consoleUrl, { email, company = "Your Company", domain = "tamidi.com" }) {
    await signInConsole(page, consoleUrl, email);
    await page.waitForURL("**/welcome");
    await page.fill("#tn", company);
    await page.fill("#dm", domain);
    await page.getByRole("button", { name: "Check DNS" }).click();
    await page.locator(".res").waitFor();
    await page.locator("input.cb").check();
    await page.getByRole("button", { name: "Continue →" }).click();
    await page.waitForURL("**/company");
}

//-- an ID token for API-level tests
export async function googleIdToken(email) {
    const res = await fetch(`${FAKE_GOOGLE}/token?email=${encodeURIComponent(email)}`);
    return (await res.json()).credential;
}
