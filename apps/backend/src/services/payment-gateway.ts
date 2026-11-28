import { Register } from "@clairejs/core";
import { PaymentServiceClient, PaymentServiceError } from "tamidi-payment-sdk/backend";

import { config } from "../config/config";
import { Errors } from "../utils/errors";

//-- The Tamidi payment service (payment.tamidi.com), through tamidi-payment-sdk. It holds the SePay link of the
//-- receiving bank account and confirms transfers by webhook (PaymentCallbackController).
@Register()
export class PaymentGateway {
    //-- PAYMENT_SERVICE_KEY is "pk_<id>.<secret>"; the SDK sends it back joined, as a bearer token
    get configured() {
        return !!this.key();
    }

    async call<T>(run: (client: PaymentServiceClient) => Promise<T>): Promise<T> {
        const key = this.key();

        if (!key) {
            throw Errors.PAYMENT_NOT_CONFIGURED("The payment service isn't configured on this server");
        }

        try {
            return await run(new PaymentServiceClient({ baseUrl: config.PAYMENT_SERVICE_URL, ...key }));
        } catch (err: unknown) {
            //-- the payment service's own message (e.g. "Bank account is already linked") is what the admin needs
            if (err instanceof PaymentServiceError) {
                throw err.isClientError ? Errors.BAD_USER_INPUT(err.message) : Errors.PAYMENT_SERVICE_FAILED(err.message);
            }
            throw err;
        }
    }

    private key() {
        const value = config.PAYMENT_SERVICE_KEY?.trim() || "";
        const dot = value.indexOf(".");
        return dot > 0 && dot < value.length - 1 ? { keyId: value.slice(0, dot), secret: value.slice(dot + 1) } : undefined;
    }
}
