//-- Best-effort fixed-window limiter per key (e.g. client IP), per process. A warm Lambda container keeps it
//-- between invocations; API Gateway throttling covers the rest. Registration tokens are 128-bit random, so this
//-- only bounds cost, not guessing.
export class RateLimiter {
    private readonly windows = new Map<string, { count: number; resetAt: number }>();

    constructor(
        private readonly limit: number,
        private readonly windowMs: number,
    ) {}

    //-- true while the key is under its limit; counts the attempt
    take(key: string, now = Date.now()) {
        if (this.windows.size > 10_000) {
            for (const [k, window] of this.windows) {
                if (window.resetAt <= now) this.windows.delete(k);
            }
        }

        const window = this.windows.get(key);
        if (!window || window.resetAt <= now) {
            this.windows.set(key, { count: 1, resetAt: now + this.windowMs });
            return true;
        }

        window.count++;
        return window.count <= this.limit;
    }
}
