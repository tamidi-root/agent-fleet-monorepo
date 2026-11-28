//-- Local stand-in for the Tamidi payment service (and SePay's hosted pages) and for VIN-CA, used only by the e2e
//-- tests. The e2e backend runs with PAYMENT_SERVICE_URL and VINCA_INVOICE_BASE_URL pointing here.
//--   payment service /v1:  prepare-link, complete-link, prepare-unlink, lookup, reuse (bearer PAYMENT_SERVICE_KEY)
//--   SePay pages:          GET /sepay/{link,unlink}/:id finishes the session and redirects to completionRedirectUri
//--   VIN-CA:               GetToken (login demo / secret) and the template list
import { createServer } from "node:http";

const PORT = Number(process.env.FAKE_PAYMENT_PORT || 4998);
export const FAKE_PAYMENT_KEY = "pk_e2e.secret";

const BASE = `http://localhost:${PORT}`;
const BANK = { bankName: "MB Bank", bankBin: "970422", accountHolderName: "TAMIDI JSC" };

//-- bankAccountId → account; one account the payment service already links for another app
const accounts = new Map([
    ["ba_myshop", { id: "ba_myshop", userId: "shop-owner", ...BANK, bankAccountNumber: "9999000111", linkStatus: "linked", linkedAt: Date.now(), service: "myshop" }],
]);
let sequence = 0;

const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
};

const readBody = (req) =>
    new Promise((resolve) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => resolve(raw ? JSON.parse(raw) : {}));
    });

//-- what the payment service answers for an account (no internal fields)
const view = ({ session, service, ...account }) => account;

const vinca = async (path, body, res) => {
    if (path.endsWith("/Authentication/GetToken")) {
        if (body.username === "demo" && body.password === "secret") {
            return json(res, 200, { success: true, result: { access_token: "vinca-token", expire_in_seconds: 3600 } });
        }
        return json(res, 200, { success: false, unAuthorizedRequest: true, error: { message: "Sai tên đăng nhập hoặc mật khẩu" } });
    }
    if (path.endsWith("/QuanLyHoaDon/DSMauHoaDonThongBao")) {
        return json(res, 200, {
            success: true,
            result: [
                { mauso: "1", kyhieu: "C26TAA", ma: "tpl-vat", ten: "Hóa đơn GTGT" },
                { mauso: "5", kyhieu: "C26TVE", ma: "tpl-ticket", ten: "Vé" },
            ],
        });
    }
    return json(res, 404, { success: false, error: { message: "not faked" } });
};

createServer(async (req, res) => {
    const url = new URL(req.url, BASE);
    const path = url.pathname;

    //-- SePay's hosted pages: the owner "approves", and the browser goes back to the caller
    const page = /^\/sepay\/(link|unlink)\/([^/]+)$/.exec(path);
    if (req.method === "GET" && page) {
        const account = accounts.get(page[2]);
        if (!account?.session) return json(res, 404, { message: "no session" });
        account.session.done = true;
        res.writeHead(302, { Location: account.session.completionRedirectUri });
        return res.end();
    }

    if (req.method !== "POST") return json(res, 404, { message: "not found" });
    const body = await readBody(req);

    if (path.startsWith("/api/services/hddtws/")) return vinca(path, body, res);

    if (req.headers.authorization !== `Bearer ${FAKE_PAYMENT_KEY}`) {
        return json(res, 401, { name: "UNAUTHORIZED", message: "Invalid API key" });
    }

    if (path === "/v1/bank-accounts/prepare-link") {
        const id = `ba_${++sequence}`;
        const linkToken = `lt_${id}`;
        accounts.set(id, { id, userId: body.userId, linkStatus: "linking", session: { kind: "link", linkToken, completionRedirectUri: body.completionRedirectUri } });
        return json(res, 200, { bankAccountId: id, authorizationUrl: `${BASE}/sepay/link/${id}`, linkToken, expiresAt: Date.now() + 600_000 });
    }

    if (path === "/v1/bank-accounts/lookup") {
        const records = [...accounts.values()]
            .filter((account) => account.linkStatus === "linked" && account.bankAccountNumber === body.bankAccountNumber)
            .map((account) => ({ bankAccountId: account.id, ...BANK, bankAccountNumber: account.bankAccountNumber, serviceName: account.service || "agents" }));
        return json(res, 200, { records });
    }

    if (path === "/v1/bank-accounts/reuse") {
        const source = accounts.get(body.sourceBankAccountId);
        if (!source || source.linkStatus !== "linked") return json(res, 404, { name: "NOT_FOUND", message: "Bank account not found" });
        const id = `ba_${++sequence}`;
        accounts.set(id, { ...source, id, userId: body.userId, service: undefined, session: undefined });
        return json(res, 200, view(accounts.get(id)));
    }

    const action = /^\/v1\/bank-accounts\/([^/]+)\/(complete-link|prepare-unlink)$/.exec(path);
    const account = action && accounts.get(decodeURIComponent(action[1]));
    if (!account) return json(res, 404, { name: "NOT_FOUND", message: "Bank account not found" });

    if (action[2] === "prepare-unlink") {
        const linkToken = `ut_${account.id}`;
        account.session = { kind: "unlink", linkToken, completionRedirectUri: body.completionRedirectUri };
        return json(res, 200, { bankAccountId: account.id, authorizationUrl: `${BASE}/sepay/unlink/${account.id}`, linkToken, expiresAt: Date.now() + 600_000 });
    }

    //-- complete-link closes either session; an unfinished page leaves the account as it was
    if (!account.session || account.session.linkToken !== body.linkToken) return json(res, 422, { name: "BAD_REQUEST", message: "Link token mismatch" });
    if (!account.session.done) return json(res, 422, { name: "BAD_REQUEST", message: "The SePay page was not completed" });
    if (account.session.kind === "link") {
        Object.assign(account, { ...BANK, bankAccountNumber: "1234567890", linkStatus: "linked", linkedAt: Date.now() });
    } else {
        Object.assign(account, { linkStatus: "unlinked", bankName: undefined, bankBin: undefined, bankAccountNumber: undefined, accountHolderName: undefined });
    }
    account.session = undefined;
    return json(res, 200, view(account));
}).listen(PORT, () => console.log(`fake payment service on ${BASE}`));
