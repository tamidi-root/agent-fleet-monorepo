import { LANGUAGES, type Language } from "common";

//-- Per-browser preferences (localStorage).
const THEME_KEY = "af.admin.theme";
const LANGUAGE_KEY = "af.admin.lang";

export type Theme = "dark" | "light";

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
