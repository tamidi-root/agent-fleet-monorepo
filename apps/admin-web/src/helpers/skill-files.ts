import { getAPI } from "@clairejs/client";

import { AdminApi, SKILL_DESCRIPTION_MAX } from "common";

import { zipFiles } from "./zip";

//-- One catalog skill as a JSON file: its details and the current version's SKILL.md.
export interface SkillFile {
    skillId: string;
    displayName: string;
    description: string;
    instructions: string;
}

export type ImportOutcome =
    | { kind: "created" }
    | { kind: "newVersion"; version: number }
    | { kind: "details" }
    | { kind: "unchanged" }
    | { kind: "failed"; reason: "invalidJson" | "invalidSkill" | "duplicate" | "error"; detail?: string };

export interface ImportResult {
    //-- the skill id, or the file name when the file can't be read as skills
    name: string;
    outcome: ImportOutcome;
}

const SKILL_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const CHANGE_NOTE = "Imported from a skill file.";

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
//-- the same text, whatever line endings the file was saved with
const same = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");

const toSkillFile = (value: unknown): SkillFile | undefined => {
    if (!isRecord(value)) return undefined;
    const skill = {
        skillId: text(value.skillId).trim().toLowerCase(),
        displayName: text(value.displayName).trim(),
        description: text(value.description).trim(),
        instructions: text(value.instructions),
    };
    const valid =
        SKILL_ID.test(skill.skillId) &&
        skill.skillId.length <= 64 &&
        !!skill.displayName &&
        skill.displayName.length <= 128 &&
        !!skill.description &&
        skill.description.length <= SKILL_DESCRIPTION_MAX &&
        !!skill.instructions.trim() &&
        skill.instructions.length <= 65536;
    return valid ? skill : undefined;
};

//-- A file holds one skill, a list of them, or `{ skills: [...] }`. Unreadable files and invalid entries come back as
//-- failed results; a skill id listed twice is imported once.
export const readSkillFiles = async (files: File[]) => {
    const skills: SkillFile[] = [];
    const failed: ImportResult[] = [];

    for (const file of files) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(await file.text());
        } catch {
            failed.push({ name: file.name, outcome: { kind: "failed", reason: "invalidJson" } });
            continue;
        }

        const entries = Array.isArray(parsed) ? parsed : isRecord(parsed) && Array.isArray(parsed.skills) ? parsed.skills : [parsed];
        entries.forEach((entry: unknown, index) => {
            const skill = toSkillFile(entry);
            const name = isRecord(entry) && text(entry.skillId) ? text(entry.skillId) : entries.length > 1 ? `${file.name} #${index + 1}` : file.name;
            if (!skill) {
                failed.push({ name, outcome: { kind: "failed", reason: "invalidSkill" } });
            } else if (skills.some((other) => other.skillId === skill.skillId)) {
                failed.push({ name: skill.skillId, outcome: { kind: "failed", reason: "duplicate", detail: file.name } });
            } else {
                skills.push(skill);
            }
        });
    }

    return { skills, failed };
};

//-- Dedup by skill id: a new id is created and published as v1; a known one gets a new published version only when its
//-- instructions differ from the current version, and its name and description updated when they differ. Safe to run
//-- again after a failure: an open draft (left by a failed run, or started by hand) is the one published.
export const importSkill = async (skill: SkillFile, known: Set<string>): Promise<ImportOutcome> => {
    const api = getAPI(AdminApi);
    const publish = async (version: number) => {
        const ref = await api.publish(skill.skillId, version, { instructions: skill.instructions, changeNote: CHANGE_NOTE });
        return ref?.version ?? version;
    };

    if (!known.has(skill.skillId)) {
        const ref = await api.createSkill(skill);
        await publish(ref?.version ?? 1);
        return { kind: "created" };
    }

    const detail = await api.getSkill(skill.skillId);
    if (!detail) throw new Error(skill.skillId);

    let detailsChanged = false;
    if (detail.displayName !== skill.displayName || (detail.description || "") !== skill.description) {
        await api.updateSkill(skill.skillId, { displayName: skill.displayName, description: skill.description });
        detailsChanged = true;
    }

    const current = detail.currentVersion ? await api.getVersion(skill.skillId, detail.currentVersion) : undefined;
    if (current && same(current.instructions || "", skill.instructions)) {
        return { kind: detailsChanged ? "details" : "unchanged" };
    }

    const draft = await api.openDraft(skill.skillId);
    const version = await publish(draft?.version ?? (detail.currentVersion || 0) + 1);
    return detail.currentVersion ? { kind: "newVersion", version } : { kind: "created" };
};

//-- every catalog skill with a published version, one JSON file each, in a zip
export const exportSkills = async () => {
    const api = getAPI(AdminApi);
    const catalog = await api.getSkillCatalog();
    const files: { name: string; content: string }[] = [];

    for (const row of catalog?.skills || []) {
        if (!row.currentVersion) continue;
        const [detail, version] = await Promise.all([api.getSkill(row.skillId), api.getVersion(row.skillId, row.currentVersion)]);
        const skill: SkillFile = {
            skillId: row.skillId,
            displayName: detail?.displayName || row.displayName,
            description: detail?.description || "",
            instructions: version?.instructions || "",
        };
        files.push({ name: `skills/${row.skillId}.json`, content: `${JSON.stringify(skill, null, 2)}\n` });
    }

    return { zip: zipFiles(files), count: files.length };
};
