import { describe, expect, it } from "vitest";

import { invoiceBillLine, invoiceInfoProblem, invoiceManaLine } from "../src";

describe("VAT invoice lines", () => {
    it("names a monthly bill by its month", () => {
        expect(invoiceBillLine("Phí sử dụng dịch vụ", Date.UTC(2026, 10, 1))).toBe("Phí sử dụng dịch vụ 11/2026");
    });

    it("names an AI credit pack by its price", () => {
        expect(invoiceManaLine("Gói AI token", 10)).toBe("Gói AI token $10");
    });
});

describe("tax invoice info", () => {
    it("takes no tax code, or one with the name and address", () => {
        expect(invoiceInfoProblem({})).toBeUndefined();
        expect(invoiceInfoProblem({ name: "Công ty A" })).toBeUndefined();
        expect(invoiceInfoProblem({ name: "Công ty A", address: "Hà Nội", taxCode: "0123456789" })).toBeUndefined();
        expect(invoiceInfoProblem({ name: "Công ty A", address: "Hà Nội", taxCode: "0123456789-001" })).toBeUndefined();
    });

    it("refuses a malformed tax code, or one without the name or address", () => {
        expect(invoiceInfoProblem({ name: "A", address: "B", taxCode: "12345" })).toBe("taxCode");
        expect(invoiceInfoProblem({ address: "B", taxCode: "0123456789" })).toBe("nameRequired");
        expect(invoiceInfoProblem({ name: "A", taxCode: "0123456789" })).toBe("addressRequired");
    });
});
