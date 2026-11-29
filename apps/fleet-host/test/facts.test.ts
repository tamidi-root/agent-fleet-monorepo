import { describe, expect, it } from "vitest";

import { macRamPct } from "../src/facts";

//-- `vm_stat` on a 16 GB Apple silicon Mac (16 KB pages): nearly no free pages, most of the rest is cache
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                3842.
Pages active:                            301234.
Pages inactive:                          289011.
Pages speculative:                         5120.
Pages throttled:                              0.
Pages wired down:                        120400.
Pages purgeable:                          10022.
"Translation faults":                 912345678.
Pages copy-on-write:                   23456789.
Pages zero filled:                    345678901.
Pages reactivated:                      1234567.
Pages purged:                            234567.
File-backed pages:                       250000.
Anonymous pages:                         345000.
Pages stored in compressor:              210000.
Pages occupied by compressor:             70000.
Decompressions:                          456789.
Compressions:                            567890.
Pageins:                                1234567.
Pageouts:                                 12345.
Swapins:                                      0.
Swapouts:                                     0.
`;

const GIB = 1024 ** 3;

describe("macOS memory", () => {
    it("counts app, wired and compressed memory, not cache (Activity Monitor's Memory Used)", () => {
        //-- (301234 + 120400 + 70000) × 16 KB ≈ 7.5 GB of 16 GB, while free pages alone would say 99.6% used
        const pct = macRamPct(VM_STAT, 16 * GIB)!;
        expect(pct).toBeGreaterThan(46);
        expect(pct).toBeLessThan(47);
    });

    it("gives up without vm_stat output", () => {
        expect(macRamPct(undefined, 16 * GIB)).toBeUndefined();
        expect(macRamPct("nothing useful", 16 * GIB)).toBeUndefined();
    });
});
