import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";
import { PayoutAccountLinkStatus, VatInvoiceConfigStatus, VatInvoiceMode, VatInvoiceProvider } from "tamidi-payment-sdk/common";

//-- the SDK's enums, so the web apps take them from "common" like every other type
export { PayoutAccountLinkStatus, VatInvoiceConfigStatus, VatInvoiceMode, VatInvoiceProvider };

//-- Platform admin, Billing tab: the receiving bank account (SePay via the Tamidi payment service) and the
//-- e-invoice provider account. Secrets (the provider password) never leave the server.

@Data()
export class AdminPayoutAccount {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true, ...Enum(PayoutAccountLinkStatus) })
    linkStatus!: PayoutAccountLinkStatus;

    @Field({})
    bankName?: string;

    @Field({})
    bankAccountNumber?: string;

    @Field({})
    accountHolderName?: string;

    @Field({ description: "The payment service's id for the account" })
    paymentBankAccountId?: string;

    @Field({ isTimestamp: true })
    linkedAt?: number;

    @Field({})
    lastError?: string;
}

@Data()
export class AdminVatInvoiceTemplate {
    @Field({ description: "Mẫu số", isRequired: true })
    invTemplateNo!: string;

    @Field({ description: "Ký hiệu", isRequired: true })
    invSeries!: string;

    @Field({})
    templateId?: string;

    @Field({})
    label?: string;
}

@Data()
export class AdminVatInvoiceProvider {
    @Field({ isRequired: true, ...Enum(VatInvoiceProvider) })
    provider!: VatInvoiceProvider;

    @Field({ description: "Configured on this server", isRequired: true })
    available!: boolean;
}

@Data()
export class AdminVatInvoiceConfig {
    @Field({ isRequired: true, ...Enum(VatInvoiceProvider) })
    provider!: VatInvoiceProvider;

    @Field({ isRequired: true, ...Enum(VatInvoiceConfigStatus) })
    status!: VatInvoiceConfigStatus;

    @Field({ isRequired: true, ...Enum(VatInvoiceMode) })
    mode!: VatInvoiceMode;

    @Field({ isRequired: true })
    taxCode!: string;

    @Field({ isRequired: true })
    username!: string;

    @Field({ isRequired: true })
    hasPassword!: boolean;

    @Field({})
    templateId?: string;

    @Field({})
    invTemplateNo?: string;

    @Field({})
    invSeries?: string;

    @Field({ isRequired: true, ...ElementDto(AdminVatInvoiceTemplate), vectorProps: { elementDataType: DataType.OBJECT } })
    templates!: AdminVatInvoiceTemplate[];

    @Field({ isTimestamp: true })
    lastValidatedAt?: number;

    @Field({})
    lastError?: string;
}

@Data()
export class AdminBillingSetup {
    @Field({ description: "The payment service key is set on this server", isRequired: true })
    paymentConfigured!: boolean;

    @Field({ description: "Stored e-invoice passwords can be encrypted on this server", isRequired: true })
    einvoiceConfigured!: boolean;

    @Field({ ...ElementDto(AdminPayoutAccount) })
    payoutAccount?: AdminPayoutAccount;

    @Field({ ...ElementDto(AdminVatInvoiceConfig) })
    einvoice?: AdminVatInvoiceConfig;

    @Field({ isRequired: true, ...ElementDto(AdminVatInvoiceProvider), vectorProps: { elementDataType: DataType.OBJECT } })
    providers!: AdminVatInvoiceProvider[];
}

@Data()
export class LinkRedirect {
    @Field({ description: "SePay page to send the browser to", isRequired: true })
    authorizationUrl!: string;
}

@Data()
export class LookupBankAccountsBody {
    @Field({ isRequired: true, textLength: 32 })
    bankAccountNumber!: string;
}

@Data()
export class LinkedBankAccount {
    @Field({ description: "The payment service's id of the row holding the link", isRequired: true })
    bankAccountId!: string;

    @Field({})
    bankName?: string;

    @Field({})
    bankAccountNumber?: string;

    @Field({})
    accountHolderName?: string;

    @Field({ description: "The app the account is linked in" })
    serviceName?: string;
}

@Data()
export class LinkedBankAccounts {
    @Field({ isRequired: true, ...ElementDto(LinkedBankAccount), vectorProps: { elementDataType: DataType.OBJECT } })
    records!: LinkedBankAccount[];
}

@Data()
export class ReuseBankAccountBody {
    @Field({ isRequired: true, textLength: 64 })
    bankAccountId!: string;
}

@Data()
export class ListVatInvoiceTemplatesBody {
    @Field({ isRequired: true, ...Enum(VatInvoiceProvider) })
    provider!: VatInvoiceProvider;

    @Field({ isRequired: true, textLength: 32 })
    taxCode!: string;

    @Field({ isRequired: true, textLength: 256 })
    username!: string;

    @Field({ description: "Blank: the stored one, for the same provider", textLength: 256 })
    password?: string;
}

@Data()
export class VatInvoiceTemplates {
    @Field({ isRequired: true, ...ElementDto(AdminVatInvoiceTemplate), vectorProps: { elementDataType: DataType.OBJECT } })
    templates!: AdminVatInvoiceTemplate[];
}

@Data()
export class SaveVatInvoiceConfigBody extends ListVatInvoiceTemplatesBody {
    @Field({ textLength: 32 })
    invTemplateNo?: string;

    @Field({ textLength: 32 })
    invSeries?: string;

    @Field({ textLength: 64 })
    templateId?: string;

    @Field({ ...Enum(VatInvoiceMode) })
    mode?: VatInvoiceMode;
}
