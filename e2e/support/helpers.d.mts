import type { Page } from "@playwright/test";

export declare const FAKE_GOOGLE: string;
export declare function routeGoogle(page: Page): Promise<void>;
export declare function signInConsole(page: Page, consoleUrl: string, email: string): Promise<void>;
export declare function signInWithNewCompany(
    page: Page,
    consoleUrl: string,
    options: { email: string; company?: string; domain?: string },
): Promise<void>;
export declare function googleIdToken(email: string): Promise<string>;
