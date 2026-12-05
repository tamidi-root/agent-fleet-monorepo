import { Data, DataType, ElementDto, Enum, Field } from "@clairejs/core";

import { ManaPurchaseStatus } from "../models/mana-purchase";

@Data()
export class ManaPack {
    @Field({ isRequired: true })
    usd!: number;

    @Field({ isRequired: true })
    mana!: number;

    @Field({ isRequired: true, floating: true })
    amount!: number;

    @Field({ isRequired: true, floating: true })
    vat!: number;

    @Field({ isRequired: true, floating: true })
    total!: number;
}

//-- the company's mana and what it can buy
@Data()
export class ManaInfo {
    @Field({ description: "Platform tokens is one of the company's AI providers", isRequired: true })
    enabled!: boolean;

    @Field({ description: "Bought − used; may be below 0 after the last call", isRequired: true })
    manaLeft!: number;

    @Field({ isRequired: true })
    manaBought!: number;

    @Field({ description: "A receiving bank account is linked: packs can be bought", isRequired: true })
    paymentsOpen!: boolean;

    @Field({ isRequired: true, textLength: 8 })
    currency!: string;

    @Field({ isRequired: true, floating: true })
    vatRate!: number;

    @Field({ isRequired: true, ...ElementDto(ManaPack), vectorProps: { elementDataType: DataType.OBJECT } })
    packs!: ManaPack[];
}

@Data()
export class BuyManaBody {
    @Field({ isRequired: true, description: "The pack, in US dollars" })
    usd!: number;
}

//-- a purchase with what the transfer needs
@Data()
export class ManaPurchaseInfo {
    @Field({ isRequired: true })
    id!: string;

    @Field({ isRequired: true })
    usd!: number;

    @Field({ isRequired: true })
    mana!: number;

    @Field({ isRequired: true, ...Enum(ManaPurchaseStatus) })
    status!: ManaPurchaseStatus;

    @Field({ isRequired: true, floating: true })
    amount!: number;

    @Field({ isRequired: true, floating: true })
    vat!: number;

    @Field({ isRequired: true, floating: true })
    total!: number;

    @Field({ isRequired: true })
    currency!: string;

    @Field({ isRequired: true, description: "The transfer memo" })
    paymentRef!: string;

    @Field({ description: "VietQR image of the transfer" })
    qrUrl?: string;

    @Field({})
    bankName?: string;

    @Field({})
    bankAccountNumber?: string;

    @Field({})
    accountHolderName?: string;

    @Field({ isRequired: true, isTimestamp: true })
    expiresAt!: number;

    @Field({ isTimestamp: true })
    paidAt?: number;
}
