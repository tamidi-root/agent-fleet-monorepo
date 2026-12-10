import { getText, Tlt } from "@clairejs/react";
import { useState } from "react";

import { listValues } from "common";

import "./tag-input.css";

//-- a list field's values as tags: Enter, space or a comma adds what is typed (a pasted list is split), × or Backspace removes.
//-- With suggestions, a list under the field offers the ones not added yet that match what is typed, "Add all" first;
//-- a suggestion's note shows beside it.
export interface Suggestion {
    value: string;
    note?: string;
}

export function TagInput({ className, id, values, onChange, placeholder, describedBy, suggestions = [] }: { className: string; id: string; values: string[]; onChange: (values: string[]) => void; placeholder: string; describedBy: string; suggestions?: Suggestion[] }) {
    const [draft, setDraft] = useState("");
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);

    const add = (text: string) => {
        const added = listValues(text).filter((value) => !values.includes(value));
        if (added.length) onChange([...values, ...added]);
        setDraft("");
    };

    const typed = draft.trim().toLowerCase();
    const matches = suggestions.filter((option) => !values.includes(option.value) && option.value.toLowerCase().includes(typed));
    //-- the options in order: "Add all" (when more than one matches), then each match
    const options: { key: string; label: string; note?: string; values: string[] }[] = [
        ...(matches.length > 1 ? [{ key: "*all", label: getText(<Tlt id="connectors.addAll" data={{ count: String(matches.length) }} />), values: matches.map((option) => option.value) }] : []),
        ...matches.map((option) => ({ key: option.value, label: option.value, note: option.note, values: [option.value] })),
    ];
    const shown = open && options.length > 0;
    const current = Math.min(active, options.length - 1);
    const listId = `${id}-list`;

    const pick = (picked: string[]) => {
        onChange([...values, ...picked]);
        setDraft("");
        setActive(0);
    };

    return (
        <div className="tags-wrap">
            <div className={`${className} tags`} onClick={(event) => (event.currentTarget.querySelector("input") as HTMLInputElement | null)?.focus()}>
                {values.map((value) => (
                    <span key={value} className="tag">
                        {value}
                        <button type="button" aria-label={`${getText(<Tlt id="connectors.remove" />)} ${value}`} onClick={() => onChange(values.filter((item) => item !== value))}>×</button>
                    </span>
                ))}
                <input
                    id={id}
                    value={draft}
                    placeholder={values.length ? "" : placeholder}
                    aria-describedby={describedBy}
                    autoComplete="off"
                    spellCheck={false}
                    {...(suggestions.length > 0 && {
                        role: "combobox",
                        "aria-autocomplete": "list" as const,
                        "aria-expanded": shown,
                        "aria-controls": listId,
                        "aria-activedescendant": shown ? `${listId}-${current}` : undefined,
                    })}
                    onFocus={() => setOpen(true)}
                    onChange={(event) => {
                        setOpen(true);
                        setActive(0);
                        if (/[\s,]/.test(event.target.value)) add(event.target.value);
                        else setDraft(event.target.value);
                    }}
                    onKeyDown={(event) => {
                        if (shown && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                            event.preventDefault();
                            setActive((current + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
                        } else if (event.key === "Enter") {
                            event.preventDefault();
                            if (shown && !(draft.trim() && !matches.length)) pick(options[current].values);
                            else add(draft);
                        } else if (event.key === "Escape" && shown) {
                            //-- closes the list, not the dialog around it
                            event.stopPropagation();
                            setOpen(false);
                        } else if (event.key === "Backspace" && !draft && values.length) onChange(values.slice(0, -1));
                    }}
                    onBlur={() => {
                        setOpen(false);
                        if (draft) add(draft);
                    }}
                />
            </div>
            {shown && (
                <ul id={listId} role="listbox" className="tags-list">
                    {options.map((option, index) => (
                        <li
                            key={option.key}
                            id={`${listId}-${index}`}
                            role="option"
                            aria-selected={index === current}
                            className={option.values.length > 1 ? "all" : undefined}
                            //-- before the field loses focus, so the pick isn't lost to the blur
                            onMouseDown={(event) => {
                                event.preventDefault();
                                pick(option.values);
                            }}
                            onMouseEnter={() => setActive(index)}>
                            {option.label}
                            {option.note && <span className="note">{option.note}</span>}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
