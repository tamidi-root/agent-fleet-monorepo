import type { Page } from "@playwright/test";

export declare const FAKE_GOOGLE: string;
export declare function routeGoogle(page: Page): Promise<void>;
export declare function signInConsole(page: Page, consoleUrl: string, email: string, options?: { unlock?: boolean }): Promise<void>;
export declare function signInWithNewCompany(
    page: Page,
    consoleUrl: string,
    options: { email: string; company?: string; domain?: string },
): Promise<string>;
export declare function rememberRecoveryCode(email: string, code: string): void;
export declare function recoveryCode(email: string): string | undefined;
export declare function unlockWithCode(page: Page, code: string): Promise<void>;
export declare function setUpKeyWithCode(page: Page, email: string): Promise<string>;
export declare function googleIdToken(email: string): Promise<string>;
export declare function consoleApi(apiUrl: string, email: string): Promise<{ headers: Record<string, string> }>;
export declare function registerComputer(apiUrl: string, email: string, name: string): Promise<string>;
export declare function registerFromCommand(apiUrl: string, command: string): Promise<string>;
export declare function computerEncryptionKey(computerId: string | undefined): import("node:crypto").KeyObject;
export declare function hostSession(
    apiUrl: string,
    computerId: string,
): Promise<{ removed: boolean; accessToken: string; tenantKey?: { fingerprint: string; encryptionPublicKey: string; signingPublicKey: string } }>;
export declare function completeSetup(apiUrl: string, email: string, options?: { computer?: boolean }): Promise<void>;
