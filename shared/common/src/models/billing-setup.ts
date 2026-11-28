import { AbstractModel, Column, DataType, Enum, Index, Model } from "@clairejs/core";
import { PayoutAccountLinkStatus, VatInvoiceConfigStatus, VatInvoiceMode, VatInvoiceProvider } from "tamidi-payment-sdk/common";

//-- The platform's billing setup, as in myshop v2: tenants pay by bank transfer (VietQR) into a bank account
//-- linked with SePay through the Tamidi payment service, and a VAT e-invoice is issued through VIN-CA or MISA.
//-- The enums are tamidi-payment-sdk's, so models, the SDK and the admin UI agree on one type.

//-- The platform's receiving bank account. SystemSetting.PAYOUT_ACCOUNT_ID names the linked one; a row left
//-- in LINKING by an abandoned SePay page is harmless.
@Model()
@Index([["paymentBankAccountId", 1]])
export class PayoutAccount extends AbstractModel {
    @Column({ description: "The payment service's id for the bank account", textLength: 64 })
    paymentBankAccountId?: string;

    @Column({ ...Enum(PayoutAccountLinkStatus), description: "SePay link status" })
    linkStatus?: PayoutAccountLinkStatus;

    @Column({ textLength: 128 })
    bankName?: string;

    @Column({ description: "Bank BIN (VietQR)", textLength: 16 })
    bankBin?: string;

    @Column({ textLength: 32 })
    bankAccountNumber?: string;

    @Column({ textLength: 128 })
    accountHolderName?: string;

    @Column({ description: "Token of the open SePay link or unlink session", textLength: 256 })
    linkToken?: string;

    @Column({ isTimestamp: true })
    linkTokenExpiresAt?: number;

    @Column({ isTimestamp: true })
    linkedAt?: number;

    @Column({ textLength: 1024 })
    lastError?: string;
}

//-- The platform's e-invoice provider account: one record. The password is stored encrypted
//-- (SECRET_ENCRYPTION_KEY), because the provider needs it back on every token fetch.
@Model()
export class VatInvoiceConfig extends AbstractModel {
    @Column({ isRequired: true, ...Enum(VatInvoiceProvider) })
    provider!: VatInvoiceProvider;

    @Column({ isRequired: true, ...Enum(VatInvoiceConfigStatus) })
    status!: VatInvoiceConfigStatus;

    @Column({ isRequired: true, ...Enum(VatInvoiceMode) })
    mode!: VatInvoiceMode;

    @Column({ isRequired: true, textLength: 32 })
    taxCode!: string;

    @Column({ isRequired: true, textLength: 256 })
    username!: string;

    @Column({ isRequired: true, textLength: 1024 })
    passwordCipher!: string;

    @Column({ description: "Templates the account offered when last read", dataType: DataType.OBJECT })
    templateCache?: Record<string, unknown>;

    @Column({ isTimestamp: true })
    templateFetchedAt?: number;

    @Column({ textLength: 64 })
    templateId?: string;

    @Column({ description: "Mẫu số", textLength: 32 })
    invTemplateNo?: string;

    @Column({ description: "Ký hiệu", textLength: 32 })
    invSeries?: string;

    @Column({ isTimestamp: true })
    lastValidatedAt?: number;

    @Column({ textLength: 1024 })
    lastError?: string;
}

//-- Payment service webhook events already applied; the unique index makes a redelivery a no-op.
@Model()
@Index([["eventId", 1]], { unique: true })
export class ProcessedEvent extends AbstractModel {
    @Column({ isRequired: true, textLength: 128 })
    eventId!: string;

    @Column({ textLength: 64 })
    eventType?: string;

    @Column({ isRequired: true, isTimestamp: true })
    processedAt!: number;
}
