import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useCallback, useEffect, useState } from "react";
import { Fields } from "ui";

import {
    COMPANY_SKILL_CHANGE_NOTE_MAX,
    COMPANY_SKILL_DESCRIPTION_MAX,
    COMPANY_SKILL_INSTRUCTIONS_MAX,
    COMPANY_SKILL_NAME_MAX,
    CompanySkillApi,
    type CompanySkillInfo,
    type CompanySkillListResponse,
    contentContext,
    RealtimeEventType,
    slugify,
} from "common";

import { requestKeySync } from "../helpers/key-sync";
import { openContent, sealContent, unlockedTenantId } from "../helpers/keys";
import { notify } from "../helpers/notify";
import { useRealtime } from "../helpers/realtime";
import { useIsOwner } from "./console-shell";
import { Loading } from "./loading";
import { Ago, ProjectsDialog } from "./projects-common";
import { ConfirmDialog } from "./projects-dialogs";

//-- Knowledge & Skills → Skills: the company's own skills (design/agent-runtime-plan.md §5.4). Each version's
//-- SKILL.md is sealed here (company content); agents that have it get it through key sync. Assign them to agents
//-- under Team, like any optional skill. A new version moves the agents with auto-update on.

interface SkillView extends Omit<CompanySkillInfo, "content"> {
    instructions?: string;
    unreadable?: boolean;
}

const contextOf = (skillId: string, version: number) => contentContext.skill(unlockedTenantId(), skillId, version);

const openSkills = async (list: CompanySkillListResponse): Promise<SkillView[]> =>
    await Promise.all(
        list.skills.map(async ({ content, ...rest }) => {
            try {
                const value = await openContent(content, contextOf(rest.skillId, rest.currentVersion));
                const instructions =
                    value &&
                    typeof value === "object" &&
                    "instructions" in value &&
                    typeof value.instructions === "string"
                        ? value.instructions
                        : "";
                return { ...rest, instructions };
            } catch {
                return { ...rest, unreadable: true };
            }
        }),
    );

const newSkillId = (name: string) =>
    `t-${slugify(name).slice(0, 40) || "skill"}-${Array.from(crypto.getRandomValues(new Uint8Array(3)), (byte) =>
        byte.toString(16).padStart(2, "0"),
    ).join("")}`;

const footer = { display: "flex", justifyContent: "flex-end", gap: 8 } as const;

function SkillDialog({
    skill,
    onClose,
    onSaved,
}: {
    skill?: SkillView;
    onClose: () => void;
    onSaved: (skills: SkillView[]) => void;
}) {
    const [name, setName] = useState(skill?.displayName || "");
    const [description, setDescription] = useState(skill?.description || "");
    const [instructions, setInstructions] = useState(skill?.instructions || "");
    const [changeNote, setChangeNote] = useState("");
    const [saving, setSaving] = useState(false);
    //-- new instructions are a new version (the old one stays as it was, for agents not updated yet)
    const newVersion = !skill || instructions !== (skill.instructions || "");

    const save = async () => {
        if (!name.trim() || !instructions.trim() || saving) return;
        setSaving(true);
        try {
            const skillId = skill?.skillId || newSkillId(name);
            const version = skill ? skill.currentVersion + 1 : 1;
            const sealed = newVersion
                ? {
                      content: await sealContent({ instructions }, contextOf(skillId, version)),
                      version,
                      ...(changeNote.trim() && { changeNote }),
                  }
                : {};
            const body = { displayName: name, description, ...sealed };
            const list = skill
                ? await getAPI(CompanySkillApi).update(skillId, body)
                : await getAPI(CompanySkillApi).create({ ...body, skillId });
            if (list) {
                requestKeySync();
                onSaved(await openSkills(list));
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <ProjectsDialog labelledBy="sk-h" width={760} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl">
                    <Tlt id="knowledge.tab.skills" />
                </span>
                <h2 id="sk-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                    <Tlt id={skill ? "skills.editTitle" : "skills.addTitle"} />
                </h2>
            </div>
            <Fields busy={saving}>
            <div className="f">
                <label className="lbl" htmlFor="sk-n">
                    <Tlt id="skills.name" />
                </label>
                <input
                    className="fin"
                    id="sk-n"
                    value={name}
                    maxLength={COMPANY_SKILL_NAME_MAX}
                    autoFocus
                    onChange={(event) => setName(event.target.value)}
                    placeholder={getText(<Tlt id="skills.namePlaceholder" />)}
                />
            </div>
            <div className="f">
                <label className="lbl" htmlFor="sk-d">
                    <Tlt id="skills.description" />
                </label>
                <input
                    className="fin"
                    id="sk-d"
                    value={description}
                    maxLength={COMPANY_SKILL_DESCRIPTION_MAX}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder={getText(<Tlt id="skills.descriptionPlaceholder" />)}
                />
            </div>
            <div className="f">
                <label className="lbl" htmlFor="sk-i">
                    <Tlt id="skills.instructions" />
                </label>
                <textarea
                    className="fin mono"
                    id="sk-i"
                    value={instructions}
                    maxLength={COMPANY_SKILL_INSTRUCTIONS_MAX}
                    onChange={(event) => setInstructions(event.target.value)}
                    placeholder={getText(<Tlt id="skills.instructionsPlaceholder" />)}
                    style={{ height: 320, padding: "10px 12px", resize: "vertical", lineHeight: "20px", fontSize: 12, fontFamily: "var(--font-mono)" }}
                />
                <span className="help">
                    <Tlt id="skills.instructionsHelp" />
                </span>
            </div>
            {skill && newVersion && (
                <div className="f">
                    <label className="lbl" htmlFor="sk-c">
                        <Tlt id="skills.changeNote" data={{ version: String(skill.currentVersion + 1) }} />
                    </label>
                    <input
                        className="fin"
                        id="sk-c"
                        value={changeNote}
                        maxLength={COMPANY_SKILL_CHANGE_NOTE_MAX}
                        onChange={(event) => setChangeNote(event.target.value)}
                        placeholder={getText(<Tlt id="skills.changeNotePlaceholder" />)}
                    />
                </div>
            )}
            </Fields>
            <div style={footer}>
                <button className="btn ghost" type="button" onClick={onClose}>
                    <Tlt id="knowledge.cancel" />
                </button>
                <button
                    className="btn primary"
                    type="button"
                    onClick={save}
                    disabled={!name.trim() || !instructions.trim() || saving}
                    aria-busy={saving}
                >
                    <Tlt
                        id={!skill ? "skills.add" : newVersion ? "skills.publish" : "knowledge.save"}
                        data={{ version: String((skill?.currentVersion || 0) + 1) }}
                    />
                </button>
            </div>
        </ProjectsDialog>
    );
}

export function CompanySkills() {
    const owner = useIsOwner();
    const [skills, setSkills] = useState<SkillView[]>();
    const [dialog, setDialog] = useState<{ kind: "edit"; skill?: SkillView } | { kind: "retire"; skill: SkillView }>();

    const load = useCallback(async () => {
        const list = await getAPI(CompanySkillApi).list();
        if (list) setSkills(await openSkills(list));
    }, []);

    useEffect(() => {
        let live = true;
        void getAPI(CompanySkillApi)
            .list()
            .then(async (list) => list && live && setSkills(await openSkills(list)));
        return () => {
            live = false;
        };
    }, []);
    useRealtime([RealtimeEventType.SKILLS], () => void load());

    const retire = async (skill: SkillView) => {
        const list = await getAPI(CompanySkillApi).retire(skill.skillId);
        if (list) {
            setSkills(await openSkills(list));
            setDialog(undefined);
            notify({ message: getText(<Tlt id="skills.retired" data={{ name: skill.displayName }} />), kind: "ok" });
        }
    };

    if (!skills) return <Loading />;

    return (
        <section className="panel" aria-labelledby="sk-list">
            <div className="ph">
                <h2 id="sk-list" className="lbl" style={{ margin: 0 }}>
                    <Tlt id="knowledge.tab.skills" />
                </h2>
                {owner && (
                    <button
                        className="btn secondary"
                        type="button"
                        aria-haspopup="dialog"
                        onClick={() => setDialog({ kind: "edit" })}
                    >
                        <Tlt id="skills.addButton" />
                    </button>
                )}
            </div>
            <p className="help" style={{ margin: 0 }}>
                <Tlt id="skills.help" />
            </p>
            <div>
                {!skills.length && (
                    <p className="meta" style={{ margin: 0 }}>
                        <Tlt id="skills.empty" />
                    </p>
                )}
                {skills.map((skill) => (
                    <div
                        key={skill.skillId}
                        className="kv"
                        style={{ gap: 14, flexWrap: "wrap" }}
                        data-testid="company-skill"
                    >
                        <span
                            style={{
                                display: "flex",
                                flexDirection: "column",
                                minWidth: 0,
                                flex: "1 1 320px",
                                color: "var(--ink)",
                                fontFamily: "Inter, sans-serif",
                                fontSize: 13,
                            }}
                        >
                            <span style={{ fontWeight: 600 }}>
                                {skill.unreadable ? <Tlt id="knowledge.unreadable" /> : skill.displayName}
                            </span>
                            {skill.description && <span className="meta">{skill.description}</span>}
                            <span className="meta">
                                <Tlt id="skills.version" data={{ version: String(skill.currentVersion) }} />
                                {skill.changeNote && skill.currentVersion > 1 && <> · {skill.changeNote}</>}
                                {" · "}
                                <Tlt id="skills.agents" data={{ count: String(skill.agents) }} />
                                {skill.agentsOnOlder > 0 && (
                                    <>
                                        {" "}
                                        (<Tlt id="skills.onOlder" data={{ count: String(skill.agentsOnOlder) }} />)
                                    </>
                                )}
                                {" · "}
                                <Tlt id="knowledge.editedBy" data={{ name: skill.updatedBy || "—" }} />{" "}
                                <Ago timestamp={skill.updatedAt} />
                            </span>
                        </span>
                        {owner && (
                            <button
                                className="btn ghost"
                                type="button"
                                disabled={skill.unreadable}
                                onClick={() => setDialog({ kind: "edit", skill })}
                            >
                                <Tlt id="knowledge.edit" />
                            </button>
                        )}
                        {owner && (
                            <button
                                className="btn ghost"
                                type="button"
                                aria-label={getText(<Tlt id="skills.retireNamed" data={{ name: skill.displayName }} />)}
                                onClick={() => setDialog({ kind: "retire", skill })}
                            >
                                <Tlt id="skills.retire" />
                            </button>
                        )}
                    </div>
                ))}
            </div>
            {dialog?.kind === "edit" && (
                <SkillDialog
                    skill={dialog.skill}
                    onClose={() => setDialog(undefined)}
                    onSaved={(next) => {
                        setSkills(next);
                        setDialog(undefined);
                    }}
                />
            )}
            {dialog?.kind === "retire" && (
                <ConfirmDialog
                    label={<Tlt id="knowledge.tab.skills" />}
                    title={<Tlt id="skills.retireTitle" data={{ name: dialog.skill.displayName }} />}
                    body={<Tlt id="skills.retireBody" data={{ count: String(dialog.skill.agents) }} />}
                    confirm={<Tlt id="skills.retire" />}
                    onConfirm={() => retire(dialog.skill)}
                    onClose={() => setDialog(undefined)}
                />
            )}
        </section>
    );
}
