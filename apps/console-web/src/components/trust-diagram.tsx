import { getText, Tlt } from "@clairejs/react";

import "./trust-diagram.css";

//-- design/encryption-plan.md §1–2: keys live on the owner's side (browser, agent computer); the platform stores and
//-- routes ciphertext only. Drawn as one SVG so it reads as a flow, not as cards.

const t = (id: string) => getText(<Tlt id={`home.trust.${id}`} />);

//-- 16×16 line glyphs, placed by their top-left corner
function Key({ x, y, muted }: { x: number; y: number; muted?: boolean }) {
    return (
        <g className={muted ? "td-icon muted" : "td-icon"} transform={`translate(${x} ${y})`}>
            <circle cx="5" cy="8" r="3.5" />
            <path d="M8.5 8H15M12.5 8v3M14.5 8v2" />
        </g>
    );
}

function Lock({ x, y }: { x: number; y: number }) {
    return (
        <g className="td-icon muted" transform={`translate(${x} ${y})`}>
            <rect x="3" y="7" width="10" height="8" rx="1.5" />
            <path d="M5 7V5a3 3 0 0 1 6 0v2" />
        </g>
    );
}

function Database({ x, y }: { x: number; y: number }) {
    return (
        <g className="td-icon muted" transform={`translate(${x} ${y})`}>
            <ellipse cx="8" cy="4" rx="5.5" ry="2" />
            <path d="M2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2" />
        </g>
    );
}

function Doc({ x, y }: { x: number; y: number }) {
    return (
        <g className="td-icon" transform={`translate(${x} ${y})`}>
            <path d="M3 1.5h6.5l3.5 3.5v9.5H3z" />
            <path d="M5.5 8.5h5M5.5 11.5h5" />
        </g>
    );
}

function Shield({ x, y }: { x: number; y: number }) {
    return (
        <g className="td-icon" transform={`translate(${x} ${y})`}>
            <path d="M8 1.5l5.5 2V8c0 3.5-2.5 5.5-5.5 6.5C5 13.5 2.5 11.5 2.5 8V3.5z" />
            <path d="M5.5 8l2 2 3-3.5" />
        </g>
    );
}

//-- two one-way flows between x1 and x2: out on top, back below; dashes march in the flow's direction
function Flow({ x1, x2, y }: { x1: number; x2: number; y: number }) {
    return (
        <g>
            <line x1={x1} y1={y - 8} x2={x2 - 2} y2={y - 8} className="td-flow" markerEnd="url(#td-flowhead)" />
            <line x1={x2} y1={y + 8} x2={x1 + 2} y2={y + 8} className="td-flow" markerEnd="url(#td-flowhead)" />
        </g>
    );
}

export function TrustDiagram() {
    const flowY = 256;
    return (
        <div className="td-wrap">
            <svg className="td" viewBox="0 0 1160 380" role="img" aria-labelledby="td-title">
                <title id="td-title">{t("alt")}</title>
                <defs>
                    <marker id="td-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                        <path d="M0 0L10 5L0 10z" className="td-arrowhead" />
                    </marker>
                    <marker id="td-flowhead" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                        <path d="M0 0L10 5L0 10z" className="td-flowhead" />
                    </marker>
                </defs>

                {/* zones */}
                <rect x="1" y="1" width="299" height="378" rx="8" className="td-zone" />
                <text x="22" y="28" className="td-zone-label">{t("zone.you")}</text>
                <rect x="380" y="1" width="400" height="378" rx="8" className="td-zone platform" />
                <text x="402" y="28" className="td-zone-label muted">{t("zone.platform")}</text>
                <rect x="860" y="1" width="299" height="378" rx="8" className="td-zone" />
                <text x="882" y="28" className="td-zone-label">{t("zone.computer")}</text>

                {/* passkey */}
                <rect x="22" y="44" width="256" height="68" rx="6" className="td-node" />
                <Shield x={40} y={59} />
                <text x="66" y="72" className="td-title">{t("passkey")}</text>
                <text x="40" y="98" className="td-hint">{t("passkeyHint")}</text>

                <line x1="150" y1="112" x2="150" y2="152" className="td-line" markerEnd="url(#td-arrow)" />
                <Key x={162} y={124} />
                <text x="184" y="136" className="td-small">{t("unlock")}</text>

                {/* browser */}
                <rect x="22" y="154" width="256" height="202" rx="6" className="td-node" />
                <path d="M22 160a6 6 0 0 1 6-6h244a6 6 0 0 1 6 6v20H22z" className="td-chrome" />
                <rect x="22" y="154" width="256" height="202" rx="6" className="td-node outline" />
                <circle cx="38" cy="167" r="3" className="td-dot" />
                <circle cx="49" cy="167" r="3" className="td-dot" />
                <circle cx="60" cy="167" r="3" className="td-dot" />
                <text x="76" y="171" className="td-small">{t("browser")}</text>
                <Key x={40} y={206} />
                <text x="66" y="218" className="td-label">{t("companyKey")}</text>
                <Doc x={40} y={246} />
                <text x="66" y="258" className="td-label">{t("readable")}</text>
                <rect x="40" y="300" width="110" height="24" rx="3" className="td-tag" />
                <text x="95" y="316" className="td-tag-text">✓ {t("reads")}</text>

                {/* platform storage: same shape as the other nodes, muted */}
                <rect x="470" y="168" width="220" height="176" rx="6" className="td-node muted" />
                <Database x={488} y={184} />
                <text x="514" y="197" className="td-title muted">{t("storage")}</text>
                <Lock x={488} y={228} />
                <text x="514" y="240" className="td-label">{t("cipher")}</text>
                <Key x={488} y={260} muted />
                <text x="514" y="272" className="td-label">{t("publicKeys")}</text>
                <rect x="488" y="300" width="140" height="24" rx="3" className="td-tag no" />
                <text x="558" y="316" className="td-tag-text no">✕ {t("noRead")}</text>

                {/* agent computer */}
                <rect x="882" y="44" width="256" height="312" rx="6" className="td-node" />
                <rect x="902" y="64" width="216" height="82" rx="4" className="td-inner" />
                <text x="918" y="90" className="td-title">{t("orchestrator")}</text>
                <Key x={918} y={112} />
                <text x="944" y="124" className="td-label">{t("agentKey")}</text>
                <line x1="1010" y1="146" x2="1010" y2="190" className="td-line" markerEnd="url(#td-arrow)" />
                <text x="1022" y="173" className="td-small">{t("opens")}</text>
                <rect x="902" y="192" width="216" height="142" rx="4" className="td-inner container" />
                <text x="918" y="218" className="td-title">{t("agent")}</text>
                <Doc x={918} y={240} />
                <text x="944" y="252" className="td-label">{t("readable")}</text>
                <rect x="918" y="292" width="110" height="24" rx="3" className="td-tag" />
                <text x="973" y="308" className="td-tag-text">✓ {t("reads")}</text>

                {/* data flows */}
                <Flow x1={278} x2={470} y={flowY} />
                <Flow x1={690} x2={882} y={flowY} />
            </svg>
        </div>
    );
}
