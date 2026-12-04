//-- A project's features, as tags on its tasks (design/task-loop-plan.md §9). The project's PM decides them. They are
//-- plain text, not sealed, so the platform can index and filter by them: short feature names only, never people,
//-- customers or anything secret.

export const TAG_MAX = 32;
export const TASK_TAGS_MAX = 5;
export const PROJECT_TAGS_MAX = 40;

//-- lower case, words joined by "-", letters and digits of any script: "Sign up" → "sign-up"
export const cleanTag = (value: unknown) =>
    typeof value === "string"
        ? value
              .toLowerCase()
              .normalize("NFC")
              .replace(/[^\p{L}\p{N}]+/gu, "-")
              .replace(/^-+|-+$/g, "")
              .slice(0, TAG_MAX)
              .replace(/-+$/g, "")
        : "";

//-- distinct clean tags, at most `max`
export const cleanTags = (values: unknown, max: number) => [...new Set((Array.isArray(values) ? values : []).map(cleanTag).filter(Boolean))].slice(0, max);
