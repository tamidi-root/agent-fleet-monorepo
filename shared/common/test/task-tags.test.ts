import { describe, expect, it } from "vitest";

import { cleanTag, cleanTags, TAG_MAX, TASK_TAGS_MAX } from "../src/task-tags";

describe("task tags", () => {
    it("are lower case words joined by a dash", () => {
        expect(cleanTag("Sign up")).toBe("sign-up");
        expect(cleanTag("  Payments / Stripe! ")).toBe("payments-stripe");
        expect(cleanTag("Đăng ký")).toBe("đăng-ký");
    });

    it("keep to their length without a trailing dash", () => {
        const tag = cleanTag("a".repeat(TAG_MAX - 1) + " b");
        expect(tag.length).toBeLessThanOrEqual(TAG_MAX);
        expect(tag.endsWith("-")).toBe(false);
    });

    it("drop empty, repeated and extra tags", () => {
        expect(cleanTags(["Sign up", "sign-up", "", "!!", 3], TASK_TAGS_MAX)).toEqual(["sign-up"]);
        expect(cleanTags(["a", "b", "c", "d", "e", "f"], TASK_TAGS_MAX)).toHaveLength(TASK_TAGS_MAX);
        expect(cleanTags("sign-up", TASK_TAGS_MAX)).toEqual([]);
    });
});
