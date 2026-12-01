import { getText, Tlt, useLanguage } from "@clairejs/react";
import { Icon } from "ui";

import type { CatalogSkill, Role } from "common";

interface Props {
    role: Role;
    required: string[];
    //-- additional skills the owner may pick: the role's defaults (and, when editing, the agent's own)
    offered: string[];
    catalog: CatalogSkill[];
    selected: string[];
    onToggle: (skillId: string) => void;
    labelOf?: (skillId: string) => string;
}

const describe = (catalog: CatalogSkill[], skillId: string) => {
    const skill = catalog.find((item) => item.skillId === skillId);
    return skill ? [skill.displayName, skill.company ? getText(<Tlt id="skills.companySkill" />) : undefined, skill.description].filter(Boolean).join(" · ") : undefined;
};

//-- Required skills come locked with the role; the role's other offered skills toggle.
//-- `bare`: no box and the same rows/chip sizes as the read-only skill list, for editing in place on a card
export function SkillPicker({ role, required, offered, catalog, selected, onToggle, labelOf = (skillId) => skillId, bare }: Props & { bare?: boolean }) {
    const [language] = useLanguage();
    const optional = catalog.filter((skill) => offered.includes(skill.skillId) && !required.includes(skill.skillId));

    const chip = bare ? { height: 28, padding: "0 10px" } : undefined;

    if (bare) {
        return (
            <>
                {required.length > 0 && (
                    <>
                        <span className="help" style={{ color: "var(--ink-muted)" }}>
                            <Tlt id="team.skills.requiredBy" data={{ role: getText(<Tlt id={`team.role.${role}`} />, language) }} />
                        </span>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {required.map((skillId) => (
                                <span key={skillId} className="chip" title={describe(catalog, skillId)}>
                                    <Icon name="lock" size={11} strokeWidth={2} />
                                    {labelOf(skillId)}
                                </span>
                            ))}
                        </div>
                        <div style={{ height: 1, background: "var(--line-100)" }} role="separator" />
                    </>
                )}
                <span className="help" style={{ color: "var(--ink-muted)" }}><Tlt id="team.skills.additionalToggle" /></span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {optional.length ? (
                        optional.map((skill) => {
                            const on = selected.includes(skill.skillId);
                            return (
                                <button key={skill.skillId} type="button" className={`chip ${on ? "on" : ""}`} aria-pressed={on} title={describe(catalog, skill.skillId)} onClick={() => onToggle(skill.skillId)} style={chip}>
                                    {labelOf(skill.skillId)}
                                </button>
                            );
                        })
                    ) : (
                        <span className="meta"><Tlt id="team.skills.none" /></span>
                    )}
                </div>
            </>
        );
    }

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: 16, background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}>
            {required.length > 0 && (
                <>
                    <span className="help" style={{ color: "var(--ink-muted)" }}>
                        <Tlt id="team.skills.requiredBy" data={{ role: getText(<Tlt id={`team.role.${role}`} />, language) }} />
                    </span>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {required.map((skillId) => (
                            <span key={skillId} className="chip req" title={describe(catalog, skillId)}>
                                <Icon name="lock" size={12} strokeWidth={2} />
                                {labelOf(skillId)}
                            </span>
                        ))}
                    </div>
                </>
            )}
            {required.length > 0 && optional.length > 0 && <div style={{ height: 1, background: "var(--line-100)", margin: "6px 0" }} role="separator" />}
            {optional.length > 0 && (
                <>
                    <span className="help" style={{ color: "var(--ink-muted)" }}><Tlt id="team.skills.additionalToggle" /></span>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {optional.map((skill) => {
                            const on = selected.includes(skill.skillId);
                            return (
                                <button
                                    key={skill.skillId}
                                    type="button"
                                    className={`chip ${on ? "on" : ""}`}
                                    aria-pressed={on}
                                    title={describe(catalog, skill.skillId)}
                                    onClick={() => onToggle(skill.skillId)}>
                                    {labelOf(skill.skillId)}
                                </button>
                            );
                        })}
                    </div>
                </>
            )}
            {!required.length && !optional.length && <span className="meta"><Tlt id="team.skills.none" /></span>}
        </div>
    );
}
