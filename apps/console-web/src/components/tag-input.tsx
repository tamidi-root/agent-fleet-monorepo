import { getText, Tlt } from "@clairejs/react";
import { useState } from "react";

import { listValues } from "common";

import "./tag-input.css";

//-- a list field's values as tags: Enter, space or a comma adds what is typed (a pasted list is split), × or Backspace removes
export function TagInput({ className, id, values, onChange, placeholder, describedBy }: { className: string; id: string; values: string[]; onChange: (values: string[]) => void; placeholder: string; describedBy: string }) {
    const [draft, setDraft] = useState("");
    const add = (text: string) => {
        const added = listValues(text).filter((value) => !values.includes(value));
        if (added.length) onChange([...values, ...added]);
        setDraft("");
    };
    return (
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
                onChange={(event) => (/[\s,]/.test(event.target.value) ? add(event.target.value) : setDraft(event.target.value))}
                onKeyDown={(event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        add(draft);
                    } else if (event.key === "Backspace" && !draft && values.length) onChange(values.slice(0, -1));
                }}
                onBlur={() => draft && add(draft)}
            />
        </div>
    );
}
