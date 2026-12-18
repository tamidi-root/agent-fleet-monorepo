import type { CatalogSkill } from "common";

interface Props {
    //-- the company's own skills (Knowledge & Skills → Skills); platform skills come with the role
    skills: CatalogSkill[];
    selected: string[];
    onChange: (selected: string[]) => void;
    labelOf?: (skillId: string) => string;
    //-- the same chip sizes as the read-only skill list, for editing in place on a card
    bare?: boolean;
}

//-- The tenant owner gives an agent company skills; each chip toggles one.
export function CompanySkillPicker({ skills, selected, onChange, labelOf = (skillId) => skillId, bare }: Props) {
    const toggle = (skillId: string) => onChange(selected.includes(skillId) ? selected.filter((id) => id !== skillId) : [...selected, skillId]);

    return (
        <div style={{ display: "flex", gap: bare ? 6 : 8, flexWrap: "wrap", alignItems: "center", minHeight: 28 }}>
            {skills.map((skill) => {
                const on = selected.includes(skill.skillId);
                return (
                    <button
                        key={skill.skillId}
                        type="button"
                        className={`chip ${on ? "on" : ""}`}
                        aria-pressed={on}
                        title={[skill.displayName, skill.description].filter(Boolean).join(" · ")}
                        onClick={() => toggle(skill.skillId)}
                        style={bare ? { height: 28, padding: "0 10px" } : undefined}>
                        {labelOf(skill.skillId)}
                    </button>
                );
            })}
        </div>
    );
}
