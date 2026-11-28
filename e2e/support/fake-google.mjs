//-- Local stand-in for Google sign-in, used only by the e2e tests:
//--   GET /certs       JWKS the backend verifies against (run the backend with GOOGLE_JWKS_URL=http://localhost:4999/certs)
//--   GET /token?...   an ID token signed like Google's: iss accounts.google.com, aud = our client id
//--   GET /gsi/client  replaces https://accounts.google.com/gsi/client in the browser (Playwright routes it here):
//--                    renderButton() draws a button that signs in as the email in localStorage "e2e.googleEmail"
import { createServer } from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const PORT = Number(process.env.FAKE_GOOGLE_PORT || 4999);
//-- must match GOOGLE_CLIENT_ID in shared/common/src/constants.ts (the audience the backend expects)
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "620174494851-pgvs67sb5qa35cq76uqlq6q7huv00rkc.apps.googleusercontent.com";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "e2e-key", alg: "RS256", use: "sig" };

const sign = (email, name) =>
    new SignJWT({ email, email_verified: true, name, picture: "" })
        .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
        .setIssuer("https://accounts.google.com")
        .setAudience(CLIENT_ID)
        .setSubject(`google-${email}`)
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(privateKey);

const gsiClient = `
(() => {
  let config;
  window.google = { accounts: { id: {
    initialize(c) { config = c; },
    prompt() {},
    disableAutoSelect() {},
    renderButton(el) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-testid", "google-button");
      button.textContent = "Google";
      button.style.cssText = "width:100%;height:100%;cursor:pointer";
      button.onclick = async () => {
        const email = localStorage.getItem("e2e.googleEmail") || "owner@example.com";
        const res = await fetch("http://localhost:${PORT}/token?email=" + encodeURIComponent(email));
        const { credential } = await res.json();
        config.callback({ credential, select_by: "btn" });
      };
      el.appendChild(button);
    },
  } } };
})();
`;

createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    res.setHeader("Access-Control-Allow-Origin", "*");

    if (url.pathname === "/certs") {
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ keys: [jwk] }));
    }

    if (url.pathname === "/token") {
        const email = url.searchParams.get("email") || "owner@example.com";
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ credential: await sign(email, url.searchParams.get("name") || email.split("@")[0]) }));
    }

    if (url.pathname === "/gsi/client") {
        res.setHeader("Content-Type", "application/javascript");
        return res.end(gsiClient);
    }

    res.statusCode = 404;
    res.end();
}).listen(PORT, () => console.log(`fake google on http://localhost:${PORT}`));
