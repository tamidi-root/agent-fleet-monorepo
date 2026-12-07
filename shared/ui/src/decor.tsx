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

//-- binary columns for the loader: each is shown twice so the flow loops seamlessly
const FLOW = ["01101001", "1001011010", "011010", "1101001011", "0100110", "10110100", "011011001", "1001101"];
//-- [duration s, delay s, opacity] per column: staggered so the columns never move together
const FLOW_TIMING: [number, number, number][] = [
    [1.4, 0, 1],
    [1.9, -0.6, 0.55],
    [1.2, -0.3, 0.85],
    [2.2, -1.1, 0.45],
    [1.6, -0.9, 0.95],
    [1.3, -0.2, 0.6],
    [2, -1.4, 0.8],
    [1.5, -0.7, 0.5],
];

//-- The loading state everywhere: 0s and 1s flowing down, with the label under them (translated by the app).
//-- `bare`: the animation only, where the text beside it says what is happening (and is the status)
export function Loader({ label, size = "md", bare }: { label: string; size?: "sm" | "md"; bare?: boolean }) {
    return (
        <span className={`af-loader ${size}`} {...(!bare && { role: "status" })}>
            <span className="af-loader-flow" aria-hidden="true">
                {FLOW.map((column, index) => {
                    const [duration, delay, opacity] = FLOW_TIMING[index];
                    return (
                        <span key={index} style={{ animationDuration: `${duration}s`, animationDelay: `${delay}s`, opacity }}>
                            {`${column}${column}`.split("").join("\n")}
                        </span>
                    );
                })}
            </span>
            {!bare && <span className="af-loader-text">{label}</span>}
        </span>
    );
}
