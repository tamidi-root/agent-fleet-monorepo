import { LANGUAGES, type Language } from "common";

//-- Per-browser preferences and the selected company (localStorage).
const TENANT_KEY = "af.tenant";
const THEME_KEY = "af.theme";
const LANGUAGE_KEY = "af.lang";

export type Theme = "dark" | "light";

export const getSelectedTenant = () => window.localStorage.getItem(TENANT_KEY) || undefined;

export const setSelectedTenant = (tenantId?: string) => {
    if (tenantId) {
        window.localStorage.setItem(TENANT_KEY, tenantId);
    } else {
        window.localStorage.removeItem(TENANT_KEY);
    }
};

export const getTheme = (): Theme => (window.localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark");

export const applyTheme = (theme: Theme) => {
    window.localStorage.setItem(THEME_KEY, theme);
    document.documentElement.dataset.theme = theme;
};

export const getLanguage = (): Language => {
    const stored = window.localStorage.getItem(LANGUAGE_KEY);
    return LANGUAGES.find((language) => language === stored) ?? "en";
};

export const saveLanguage = (language: Language) => {
    window.localStorage.setItem(LANGUAGE_KEY, language);
    document.documentElement.lang = language;
};

//-- Focus Mode or Setup Mode, per company on this device (design/focus-mode-plan.md §1); unset until the person picks one
export type ConsoleMode = "focus" | "setup";
const modeKey = (tenantId: string) => `af.mode.${tenantId}`;

export const getMode = (tenantId: string): ConsoleMode | undefined => {
    const stored = window.localStorage.getItem(modeKey(tenantId));
    return stored === "focus" || stored === "setup" ? stored : undefined;
};

export const saveMode = (tenantId: string, mode: ConsoleMode) => window.localStorage.setItem(modeKey(tenantId), mode);

//-- the project last opened in Focus Mode, per company on this device
const focusProjectKey = (tenantId: string) => `af.focus.${tenantId}`;
export const getFocusProject = (tenantId: string) => window.localStorage.getItem(focusProjectKey(tenantId)) || undefined;
export const saveFocusProject = (tenantId: string, projectId: string) => window.localStorage.setItem(focusProjectKey(tenantId), projectId);
