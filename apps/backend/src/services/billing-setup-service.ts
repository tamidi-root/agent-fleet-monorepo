import { AbstractLogger, Register } from "@clairejs/core";
import { AbstractDbAdapter } from "@clairejs/orm";
import { AbstractService } from "@clairejs/server";
import {
    type AbstractVatInvoiceProvider,
    BANK_ACCOUNT_LINK_FAILED_EVENT,
    BANK_ACCOUNT_LINKED_EVENT,
    BANK_ACCOUNT_UNLINKED_EVENT,
    type BankAccount,
    checkVatInvoiceSeriesSupport,
    decryptSecret,
    encryptSecret,
    PayoutAccountLinkStatus,
    type VatInvoiceCredentials,
    VatInvoiceConfigStatus,
    VatInvoiceMode,
    VatInvoiceProviderError,
    VatInvoiceProviderRegistry,
    VatInvoiceSeriesSupport,
    type VatInvoiceTemplateOption,
    splitVatAmounts,
    type VatInvoiceBuyer,
    type VatInvoiceOutcome,
    type VatLineInput,
    VatPriceMode,
} from "tamidi-payment-sdk/backend";
import { MisaClient, MisaVatInvoiceProvider } from "tamidi-payment-sdk/backend/misa";
import { VinCaClient, VinCaVatInvoiceProvider } from "tamidi-payment-sdk/backend/vinca";

import {
    type AdminBillingSetup,
    type AdminPayoutAccount,
    type AdminVatInvoiceConfig,
    type LinkedBankAccounts,
    type LinkRedirect,
    type ListVatInvoiceTemplatesBody,
    PayoutAccount,
    type SaveVatInvoiceConfigBody,
    type SystemSetting,
    VatInvoiceConfig,
} from "common";

import { config } from "../config/config";
import { Errors } from "../utils/errors";
import { PaymentGateway } from "./payment-gateway";
import { clearable } from "./project-service";
import { SystemSettingService } from "./system-setting-service";

//-- the payment service's "caller's own id for the account owner": the platform itself owns the account
const PLATFORM_OWNER = "platform";
const MERCHANT_NAME = "Tamidi Agents";

export type LinkAction = "link" | "unlink";

//-- The platform's billing setup, as in myshop v2 (admin settings, Billing and E-invoice): the receiving bank
//-- account is linked with SePay through the Tamidi payment service, and the e-invoice provider account (VIN-CA
//-- or MISA) is validated against the provider before it is stored, with its password encrypted.
@Register()
export class BillingSetupService extends AbstractService {
    private readonly providers: VatInvoiceProviderRegistry;

    constructor(
        protected readonly db: AbstractDbAdapter,
        private readonly logger: AbstractLogger,
        private readonly gateway: PaymentGateway,
        private readonly systemSettingService: SystemSettingService,
    ) {
        super(db);

        //-- getters, so the clients read the config as it is when they call
        const vinca = new VinCaClient({
            get baseUrl() {
                return config.VINCA_INVOICE_BASE_URL;
            },
            //-- VIN-CA only accepts Vietnamese IPs: deployed environments reach it through the Vietnam relay
            fetch: (input, init) => {
                if (!config.VN_PROXY_TOKEN) {
                    return fetch(input, init);
                }
                const headers = new Headers(init?.headers);
                headers.set("x-proxy-token", config.VN_PROXY_TOKEN);
                return fetch(input, { ...init, headers });
            },
        });
        const misa = new MisaClient({
            get baseUrl() {
                return config.MISA_INVOICE_BASE_URL;
            },
            get clientId() {
                return config.MISA_CLIENT_ID;
            },
            get clientSecret() {
                return config.MISA_CLIENT_SECRET;
            },
        });
        this.providers = new VatInvoiceProviderRegistry([new VinCaVatInvoiceProvider(vinca), new MisaVatInvoiceProvider(misa)]);
    }

    async getSetup(): Promise<AdminBillingSetup> {
        const [payoutAccount, einvoice] = await Promise.all([this.currentPayoutAccount(), this.einvoiceRecord()]);
        return {
            paymentConfigured: this.gateway.configured,
            einvoiceConfigured: !!this.encryptionKey(),
            payoutAccount: payoutAccount && this.toPayoutAccount(payoutAccount),
            einvoice: einvoice && this.toEinvoice(einvoice),
            providers: this.providers.getDescriptors().map(({ provider, available }) => ({ provider, available })),
        };
    }

    //-- payout account

    //-- Starts a SePay link: a new row in LINKING, then the admin's browser goes to SePay's page, which comes back
    //-- through PaymentCallbackController (completeCallback).
    async prepareLink(): Promise<LinkRedirect> {
        await this.assertNoLinkedAccount();
        const account = await this.db.use(PayoutAccount).createOne({ linkStatus: PayoutAccountLinkStatus.LINKING });
        const session = await this.gateway.call((client) =>
            client.prepareLink({ userId: PLATFORM_OWNER, merchantName: MERCHANT_NAME, completionRedirectUri: this.completionUri(account.id, "link") }),
        );

        await this.db.use(PayoutAccount).updateById(
            account.id,
            clearable<PayoutAccount>({
                paymentBankAccountId: session.bankAccountId,
                linkToken: session.linkToken,
                linkTokenExpiresAt: session.expiresAt,
                lastError: null,
            }),
        );
        return { authorizationUrl: session.authorizationUrl };
    }

    //-- SePay links a bank account only once, and its page fails without coming back for one already linked (here
    //-- or in another app on the payment service), so the admin checks the number first and reuses a match.
    async lookupLinked(bankAccountNumber: string): Promise<LinkedBankAccounts> {
        const number = bankAccountNumber.replace(/\s/g, "");
        if (!/^\d{4,32}$/.test(number)) {
            throw Errors.BAD_USER_INPUT("Bank account number: digits only");
        }

        const { records } = await this.gateway.call((client) => client.lookupLinkedBankAccounts(number));
        return {
            records: records.map((record) => ({
                bankAccountId: record.bankAccountId,
                bankName: record.bankName,
                bankAccountNumber: record.bankAccountNumber,
                accountHolderName: record.accountHolderName,
                serviceName: record.serviceName,
            })),
        };
    }

    async reuseLinked(sourceBankAccountId: string) {
        await this.assertNoLinkedAccount();
        const remote = await this.gateway.call((client) => client.reuseBankAccount({ userId: PLATFORM_OWNER, sourceBankAccountId }));

        if (remote.linkStatus !== PayoutAccountLinkStatus.LINKED) {
            throw Errors.BAD_USER_INPUT(remote.lastError || "That account is no longer linked");
        }

        //-- reusing the same link twice answers with the same remote account: keep one row for it
        const account =
            (await this.db.use(PayoutAccount).getOne({ _eq: { paymentBankAccountId: remote.id } })) ||
            (await this.db.use(PayoutAccount).createOne({ paymentBankAccountId: remote.id, linkStatus: PayoutAccountLinkStatus.LINKED }));
        await this.applyRemote(account.id, remote);
        return await this.getSetup();
    }

    async prepareUnlink(): Promise<LinkRedirect> {
        const account = await this.currentPayoutAccount();

        if (!account || account.linkStatus !== PayoutAccountLinkStatus.LINKED || !account.paymentBankAccountId) {
            throw Errors.BAD_USER_INPUT("No bank account is linked");
        }

        const paymentBankAccountId = account.paymentBankAccountId;
        const session = await this.gateway.call((client) => client.prepareUnlink(paymentBankAccountId, this.completionUri(account.id, "unlink")));
        await this.db.use(PayoutAccount).updateById(
            account.id,
            clearable<PayoutAccount>({ linkToken: session.linkToken, linkTokenExpiresAt: session.expiresAt, lastError: null }),
        );
        return { authorizationUrl: session.authorizationUrl };
    }

    //-- SePay's page is done (link or unlink): the payment service owns the session and answers with the account
    //-- as it now is, linked or unlinked.
    async completeCallback(payoutAccountId: string): Promise<PayoutAccountLinkStatus> {
        const account = await this.db.use(PayoutAccount).getById(payoutAccountId);

        if (!account?.paymentBankAccountId || !account.linkToken) {
            throw Errors.NOT_FOUND("No open link session for this account");
        }

        const { paymentBankAccountId, linkToken } = account;
        let remote: BankAccount;
        try {
            remote = await this.gateway.call((client) => client.completeLink(paymentBankAccountId, linkToken));
        } catch (err: unknown) {
            await this.db.use(PayoutAccount).updateById(account.id, {
                lastError: err instanceof Error ? err.message : "The bank account link was not completed",
            });
            throw err;
        }
        return await this.applyRemote(account.id, remote);
    }

    //-- `bank_account.*` webhook events. Silent on an account that isn't ours: the payment service retries
    //-- anything but a 2xx forever.
    async applyBankAccountEvent(eventType: string, data: Record<string, unknown>) {
        const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
        const bankAccountId = text(data.bankAccountId);
        const account = bankAccountId && (await this.db.use(PayoutAccount).getOne({ _eq: { paymentBankAccountId: bankAccountId } }));

        if (!bankAccountId || !account) {
            this.logger.info("Ignoring a bank account event for an unknown account", { eventType, bankAccountId });
            return;
        }

        if (eventType === BANK_ACCOUNT_UNLINKED_EVENT) {
            await this.clearPayoutAccount(account.id);
        } else if (eventType === BANK_ACCOUNT_LINK_FAILED_EVENT) {
            await this.db.use(PayoutAccount).updateById(account.id, {
                linkStatus: PayoutAccountLinkStatus.LINKING,
                lastError: text(data.error) || "The bank account link failed",
            });
        } else if (eventType === BANK_ACCOUNT_LINKED_EVENT) {
            await this.applyRemote(account.id, {
                id: bankAccountId,
                userId: PLATFORM_OWNER,
                bankName: text(data.bankName),
                bankBin: text(data.bankBin),
                bankAccountNumber: text(data.bankAccountNumber),
                accountHolderName: text(data.accountHolderName),
                linkStatus: PayoutAccountLinkStatus.LINKED,
                linkedAt: typeof data.linkedAt === "number" ? data.linkedAt : Date.now(),
            });
        }
    }

    //-- where SePay's page sends the browser back (API_PUBLIC_URL), and where that sends it on (the admin)
    completionUri(payoutAccountId: string, action: LinkAction) {
        const url = new URL(`/billing/payout/${payoutAccountId}/callback`, config.API_PUBLIC_URL);
        url.searchParams.set("action", action);
        return url.toString();
    }

    adminReturnUrl(status: PayoutAccountLinkStatus | "failed", message?: string) {
        const url = new URL("/settings", config.ADMIN_WEB_URL);
        url.searchParams.set("tab", "billing");
        url.searchParams.set("payout", status);
        if (message) {
            url.searchParams.set("message", message.slice(0, 300));
        }
        return url.toString();
    }

    //-- the receiving bank account tenants pay into, when one is linked
    async linkedPayoutAccount() {
        const account = await this.currentPayoutAccount();
        return account?.linkStatus === PayoutAccountLinkStatus.LINKED && account.paymentBankAccountId ? account : undefined;
    }

    private async currentPayoutAccount() {
        const id = (await this.systemSettingService.getSettings())?.PAYOUT_ACCOUNT_ID;
        return id ? await this.db.use(PayoutAccount).getById(id) : undefined;
    }

    private async assertNoLinkedAccount() {
        if ((await this.currentPayoutAccount())?.linkStatus === PayoutAccountLinkStatus.LINKED) {
            throw Errors.BAD_USER_INPUT("Unlink the current bank account first");
        }
    }

    //-- mirror the payment service's account; a linked one becomes the platform's receiving account
    private async applyRemote(payoutAccountId: string, remote: BankAccount): Promise<PayoutAccountLinkStatus> {
        if (remote.linkStatus === PayoutAccountLinkStatus.UNLINKED) {
            await this.clearPayoutAccount(payoutAccountId);
            return PayoutAccountLinkStatus.UNLINKED;
        }

        const status = remote.linkStatus === PayoutAccountLinkStatus.LINKED ? PayoutAccountLinkStatus.LINKED : PayoutAccountLinkStatus.LINKING;
        await this.db.use(PayoutAccount).updateById(
            payoutAccountId,
            clearable<PayoutAccount>({
                paymentBankAccountId: remote.id,
                linkStatus: status,
                bankName: remote.bankName,
                bankBin: remote.bankBin,
                bankAccountNumber: remote.bankAccountNumber,
                accountHolderName: remote.accountHolderName,
                linkedAt: remote.linkedAt,
                //-- the payment service drops lastError on success; a stale one must not stay next to a linked account
                lastError: remote.lastError ?? null,
            }),
        );

        if (status === PayoutAccountLinkStatus.LINKED) {
            await this.systemSettingService.saveSettings({ PAYOUT_ACCOUNT_ID: payoutAccountId });
            this.logger.info("Platform bank account linked", { payoutAccountId, paymentBankAccountId: remote.id });
        }
        return status;
    }

    private async clearPayoutAccount(payoutAccountId: string) {
        await this.db.use(PayoutAccount).updateById(
            payoutAccountId,
            clearable<PayoutAccount>({
                linkStatus: PayoutAccountLinkStatus.UNLINKED,
                bankName: null,
                bankBin: null,
                bankAccountNumber: null,
                accountHolderName: null,
                linkToken: null,
                linkTokenExpiresAt: null,
                linkedAt: null,
                lastError: null,
            }),
        );

        if ((await this.systemSettingService.getSettings())?.PAYOUT_ACCOUNT_ID === payoutAccountId) {
            await this.systemSettingService.saveSettings(clearable<SystemSetting>({ PAYOUT_ACCOUNT_ID: null }));
        }
        this.logger.info("Platform bank account unlinked", { payoutAccountId });
    }

    private toPayoutAccount(account: PayoutAccount): AdminPayoutAccount {
        return {
            id: account.id,
            linkStatus: account.linkStatus || PayoutAccountLinkStatus.UNLINKED,
            bankName: account.bankName,
            bankAccountNumber: account.bankAccountNumber,
            accountHolderName: account.accountHolderName,
            paymentBankAccountId: account.paymentBankAccountId,
            linkedAt: account.linkedAt,
            lastError: account.lastError,
        };
    }

    //-- e-invoice provider account

    async listTemplates(body: ListVatInvoiceTemplatesBody) {
        const existing = await this.einvoiceRecord();
        const credentials = this.credentialsFrom(body, existing);

        //-- not validating first: that mints a fresh token each time and the provider rate-limits it; listing
        //-- needs a token of its own, so a wrong login is refused here anyway
        return { templates: await this.provider(body.provider, (provider) => provider.listTemplates(credentials)) };
    }

    //-- validated against the provider before anything is stored: a rejected login must never be saved
    async saveEinvoice(body: SaveVatInvoiceConfigBody) {
        const existing = await this.einvoiceRecord();
        const credentials = this.credentialsFrom(body, existing);
        const provider = this.providers.get(body.provider);
        const templates = await this.provider(body.provider, async (found) => {
            await found.validateCredentials(credentials);
            return await found.listTemplates(credentials);
        });
        const template = this.pickTemplate(provider, templates, body);

        const record: Partial<VatInvoiceConfig> = {
            provider: body.provider,
            status: VatInvoiceConfigStatus.ACTIVE,
            mode: body.mode || existing?.mode || VatInvoiceMode.AUTO,
            taxCode: credentials.taxCode,
            username: credentials.username,
            passwordCipher: this.encrypt(credentials.password),
            templateCache: { templates },
            templateFetchedAt: Date.now(),
            lastValidatedAt: Date.now(),
        };
        const chosen = clearable<VatInvoiceConfig>({
            templateId: template?.templateId ?? null,
            invTemplateNo: template?.invTemplateNo ?? null,
            invSeries: template?.invSeries ?? null,
            lastError: null,
        });

        if (existing) {
            await this.db.use(VatInvoiceConfig).updateById(existing.id, { ...record, ...chosen });
        } else {
            await this.db.use(VatInvoiceConfig).createOne({ ...record, ...chosen });
        }
        return await this.getSetup();
    }

    //-- manual on purpose: a background refresh that silently changed the series would change what is issued
    async refreshTemplates() {
        const existing = await this.requireEinvoice();
        const credentials = this.storedCredentials(existing);
        const templates = await this.provider(existing.provider, (provider) => provider.listTemplates(credentials));
        await this.db.use(VatInvoiceConfig).updateById(existing.id, { templateCache: { templates }, templateFetchedAt: Date.now() });
        return await this.getSetup();
    }

    async disableEinvoice() {
        const existing = await this.requireEinvoice();
        await this.db.use(VatInvoiceConfig).updateById(existing.id, { status: VatInvoiceConfigStatus.DISABLED });
        return await this.getSetup();
    }

    //-- Issue a VAT e-invoice through the platform's provider account. Undefined: no active account (nothing issued).
    //-- AUTO publishes; DRAFT (or a provider that can't sign in the cloud) pushes a draft for the admin to sign.
    async issueInvoice(input: { refId: string; buyer: VatInvoiceBuyer; lines: VatLineInput[]; vatRate: number; invoiceDate: number }): Promise<VatInvoiceOutcome | undefined> {
        const record = await this.einvoiceRecord();
        if (!record || record.status !== VatInvoiceConfigStatus.ACTIVE || !record.invTemplateNo || !record.invSeries || !this.encryptionKey()) {
            return undefined;
        }
        const provider = this.providers.get(record.provider);
        if (!provider.isAvailable()) {
            return undefined;
        }
        const request = {
            refId: input.refId,
            credentials: this.storedCredentials(record),
            template: { invTemplateNo: record.invTemplateNo, invSeries: record.invSeries, ...(record.templateId && { templateId: record.templateId }) },
            buyer: input.buyer,
            amounts: splitVatAmounts(input.lines, input.vatRate, VatPriceMode.EXCLUSIVE),
            invoiceDate: input.invoiceDate,
        };
        if (record.mode === VatInvoiceMode.DRAFT) {
            return await provider.issueDraft(request);
        }
        const outcome = await provider.issue(request);
        return outcome.signingUnavailable ? await provider.issueDraft(request) : outcome;
    }

    private async einvoiceRecord() {
        const [record] = await this.db.use(VatInvoiceConfig).getRecords({}, { limit: 1 });
        return record;
    }

    private async requireEinvoice() {
        const record = await this.einvoiceRecord();
        if (!record) {
            throw Errors.NOT_FOUND("No e-invoice provider account is set up");
        }
        return record;
    }

    //-- a blank password means "the stored one", which only a config for the same provider has
    private credentialsFrom(body: ListVatInvoiceTemplatesBody, existing?: VatInvoiceConfig): VatInvoiceCredentials {
        const taxCode = body.taxCode.replace(/\s/g, "");
        const username = body.username.trim();

        if (!/^\d{10}(-\d{3})?$/.test(taxCode)) {
            throw Errors.BAD_USER_INPUT("Tax code: 10 digits, or 10 digits, a dash and 3 digits");
        }
        if (!username) {
            throw Errors.BAD_USER_INPUT("Username is required");
        }

        const password = body.password || (existing?.provider === body.provider ? this.decrypt(existing.passwordCipher) : undefined);
        if (!password) {
            throw Errors.BAD_USER_INPUT("Password is required");
        }
        return { taxCode, username, password };
    }

    private storedCredentials(record: VatInvoiceConfig): VatInvoiceCredentials {
        return { taxCode: record.taxCode, username: record.username, password: this.decrypt(record.passwordCipher) };
    }

    //-- run against a provider; its errors (wrong login, unavailable) are the admin's to fix
    private async provider<T>(name: VatInvoiceConfig["provider"], run: (provider: AbstractVatInvoiceProvider) => Promise<T>) {
        const provider = this.providers.get(name);
        if (!provider.isAvailable()) {
            throw Errors.BAD_USER_INPUT("This e-invoice provider isn't available on this server");
        }
        try {
            return await run(provider);
        } catch (err: unknown) {
            if (err instanceof VatInvoiceProviderError) {
                throw Errors.BAD_USER_INPUT(err.message);
            }
            throw err;
        }
    }

    //-- one template is not a choice; several are, because the series decides what kind of document is issued
    private pickTemplate(provider: AbstractVatInvoiceProvider, templates: VatInvoiceTemplateOption[], body: SaveVatInvoiceConfigBody) {
        let template: VatInvoiceTemplateOption | undefined;

        if (body.invTemplateNo && body.invSeries) {
            template = templates.find((item) => item.invTemplateNo === body.invTemplateNo && item.invSeries === body.invSeries);
            if (!template) {
                throw Errors.BAD_USER_INPUT("The selected invoice template no longer exists");
            }
        } else if (templates.length === 1) {
            template = templates[0];
        } else if (templates.length > 1) {
            throw Errors.BAD_USER_INPUT("Select which invoice template to use");
        }

        if (template) {
            const series = provider.seriesSignature(template) || "";
            const support = checkVatInvoiceSeriesSupport(series, template.invTemplateNo);
            if (support === VatInvoiceSeriesSupport.UNSUPPORTED_KIND) {
                throw Errors.BAD_USER_INPUT(`Series ${series} is not an invoice series (hóa đơn GTGT or hóa đơn bán hàng)`);
            }
            if (support === VatInvoiceSeriesSupport.UNSUPPORTED_FORM) {
                throw Errors.BAD_USER_INPUT(`Series ${series} can't be issued from this system`);
            }
            if (support !== VatInvoiceSeriesSupport.SUPPORTED) {
                throw Errors.BAD_USER_INPUT(`Series ${series} is not a recognisable invoice series (ký hiệu hóa đơn)`);
            }
        }
        return template;
    }

    private toEinvoice(record: VatInvoiceConfig): AdminVatInvoiceConfig {
        const cached = record.templateCache as { templates?: VatInvoiceTemplateOption[] } | undefined;
        return {
            provider: record.provider,
            status: record.status,
            mode: record.mode,
            taxCode: record.taxCode,
            username: record.username,
            hasPassword: !!record.passwordCipher,
            templateId: record.templateId,
            invTemplateNo: record.invTemplateNo,
            invSeries: record.invSeries,
            templates: cached?.templates || [],
            lastValidatedAt: record.lastValidatedAt,
            lastError: record.lastError,
        };
    }

    //-- SECRET_ENCRYPTION_KEY: 32 bytes, base64
    private encryptionKey() {
        const key = config.SECRET_ENCRYPTION_KEY?.trim();
        return key && Buffer.from(key, "base64").length === 32 ? key : undefined;
    }

    private encrypt(secret: string) {
        const key = this.encryptionKey();
        if (!key) {
            throw Errors.EINVOICE_NOT_CONFIGURED("Secret encryption isn't configured on this server");
        }
        return encryptSecret(secret, key);
    }

    private decrypt(cipher: string) {
        const key = this.encryptionKey();
        if (!key) {
            throw Errors.EINVOICE_NOT_CONFIGURED("Secret encryption isn't configured on this server");
        }
        return decryptSecret(cipher, key);
    }
}
