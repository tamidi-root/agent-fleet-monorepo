//-- Corner brackets (hero panels only) and the faint glyph rain (home hero and sign-in only).
export function Brackets() {
    return (
        <>
            <span className="af-bk tl" aria-hidden="true" />
            <span className="af-bk tr" aria-hidden="true" />
            <span className="af-bk bl" aria-hidden="true" />
            <span className="af-bk br" aria-hidden="true" />
        </>
    );
}

const COLUMNS = ["ﾐ1ｶ0ﾂ7ﾈｱ3ﾘ", "0ﾓｼ1ﾀﾌ9", "ﾅ2ﾖ0ｷ1ﾛﾇ6ﾝｦ", "1ﾒﾈｿ0", "ｳ4ﾏｶ2ﾍ9ﾑ0"];

export function GlyphRain({ style }: { style?: React.CSSProperties }) {
    return (
        <div className="af-rain" aria-hidden="true" style={style}>
            {COLUMNS.map((column, index) => (
                <span key={index}>{column.split("").join("\n")}</span>
            ))}
        </div>
    );
}
