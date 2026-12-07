import { getText, Tlt, useLanguage } from "@clairejs/react";
import { Icon } from "ui";

import type { CatalogSkill, Role, RolePack } from "common";

interface Props {
    role: Role;
    required: string[];
    //-- additional skills the owner may pick: the role's optional ones (and, when editing, the agent's own)
    offered: string[];
    //-- the role's packs: picking one ticks its skills, unioned with what is ticked
    packs: RolePack[];
    catalog: CatalogSkill[];
    selected: string[];
    onChange: (selected: string[]) => void;
    labelOf?: (skillId: string) => string;
}

const describe = (catalog: CatalogSkill[], skillId: string) => {
    const skill = catalog.find((item) => item.skillId === skillId);
    return skill ? [skill.displayName, skill.company ? getText(<Tlt id="skills.companySkill" />) : undefined, skill.description].filter(Boolean).join(" · ") : undefined;
};

//-- Required skills come locked with the role; the role's other offered skills toggle.
//-- `bare`: no box and the same rows/chip sizes as the read-only skill list, for editing in place on a card
//-- The role's packs: picking one ticks its skills (unioned with what is ticked); a pack is on when all its skills are
//-- ticked; turned off, it unticks its skills except those another pack that is on still has. Without `onChange`, the
//-- same row read-only (an agent's page outside edit mode keeps its height).
export function PackChips({ packs, pickable, selected, onChange, bare }: { packs: RolePack[]; pickable: string[]; selected: string[]; onChange?: (selected: string[]) => void; bare?: boolean }) {
    const skillsOf = (pack: RolePack) => pack.skillIds.filter((skillId) => pickable.includes(skillId));
    const shown = packs.filter((pack) => skillsOf(pack).length);
    const isOn = (pack: RolePack) => skillsOf(pack).every((skillId) => selected.includes(skillId));

    const toggle = (pack: RolePack) => {
        if (!onChange) return;
        if (!isOn(pack)) {
            onChange([...new Set([...selected, ...skillsOf(pack)])]);
            return;
        }
        const kept = new Set(shown.filter((other) => other.id !== pack.id && isOn(other)).flatMap(skillsOf));
        onChange(selected.filter((skillId) => !skillsOf(pack).includes(skillId) || kept.has(skillId)));
    };

    if (!shown.length) return null;
    return (
        <>
            <span className="help" style={{ color: "var(--ink-muted)" }}><Tlt id="team.skills.packs" /></span>
            <div style={{ display: "flex", gap: bare ? 6 : 8, flexWrap: "wrap" }}>
                {shown.map((pack) => {
                    const on = isOn(pack);
                    return (
                        <button
                            key={pack.id}
                            type="button"
                            className={`chip ${on ? "on" : ""}`}
                            aria-pressed={on}
                            disabled={!onChange}
                            title={[pack.description, skillsOf(pack).join(", ")].filter(Boolean).join(" · ")}
                            onClick={() => toggle(pack)}
                            style={{ ...(bare && { height: 28, padding: "0 10px" }), ...(!onChange && { cursor: "default" }) }}>
                            {pack.name}
                        </button>
                    );
                })}
            </div>
        </>
    );
}

export function SkillPicker({ role, required, offered, packs, catalog, selected, onChange, labelOf = (skillId) => skillId, bare }: Props & { bare?: boolean }) {
    const [language] = useLanguage();
    const optional = catalog.filter((skill) => offered.includes(skill.skillId) && !required.includes(skill.skillId));

    const onToggle = (skillId: string) => onChange(selected.includes(skillId) ? selected.filter((id) => id !== skillId) : [...selected, skillId]);

    const chip = bare ? { height: 28, padding: "0 10px" } : undefined;

    const packRow = <PackChips packs={packs} pickable={optional.map((skill) => skill.skillId)} selected={selected} onChange={onChange} bare={bare} />;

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
                {packRow}
                <span className="help" style={{ color: "var(--ink-muted)" }}><Tlt id="team.skills.additionalToggle" /></span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", minHeight: 28 }}>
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
            {packRow}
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
