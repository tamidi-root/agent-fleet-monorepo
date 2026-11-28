import { getText, Tlt, useLanguage } from "@clairejs/react";
import { Icon } from "ui";

import type { CatalogSkill, Role } from "common";

interface Props {
    role: Role;
    required: string[];
    catalog: CatalogSkill[];
    selected: string[];
    onToggle: (skillId: string) => void;
    labelOf?: (skillId: string) => string;
}

const describe = (catalog: CatalogSkill[], skillId: string) => {
    const skill = catalog.find((item) => item.skillId === skillId);
    return skill ? [skill.displayName, skill.description].filter(Boolean).join(" · ") : undefined;
};

//-- Required skills come locked with the role; additional ones toggle.
export function SkillPicker({ role, required, catalog, selected, onToggle, labelOf = (skillId) => skillId }: Props) {
    const [language] = useLanguage();
    const optional = catalog.filter((skill) => !required.includes(skill.skillId));

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: 16, background: "var(--bg-100)", border: "1px solid var(--line-100)", borderRadius: 4 }}>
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
            <div style={{ height: 1, background: "var(--line-100)", margin: "6px 0" }} role="separator" />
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
        </div>
    );
}
