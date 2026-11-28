import type { Language } from "common";

//-- One pair of files per area: <area>.en.json and <area>.vi.json. Keys are prefixed with the area.
const files = import.meta.glob<Record<string, string>>("./*.json", { eager: true, import: "default" });

const merge = (language: Language) =>
    Object.entries(files)
        .filter(([path]) => path.endsWith(`.${language}.json`))
        .reduce<Record<string, string>>((all, [, entries]) => ({ ...all, ...entries }), {});

export const translations = {
    en: Promise.resolve(merge("en")),
    vi: Promise.resolve(merge("vi")),
};
