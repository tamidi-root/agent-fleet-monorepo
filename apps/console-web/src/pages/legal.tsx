import { getText, Tlt, useLanguage } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useEffect } from "react";

import { saveLanguage } from "../helpers/preferences";

import "./legal.css";

const SECTIONS = { terms: 14, privacy: 11 } as const;

type Doc = keyof typeof SECTIONS;

//-- Section bodies are plain text: blank lines split paragraphs, lines starting with "- " make a list.
function Body({ text }: { text: string }) {
    return (
        <>
            {text.split("\n\n").map((block, index) => {
                const lines = block.split("\n");
                return lines.every((line) => line.startsWith("- ")) ? (
                    <ul key={index}>
                        {lines.map((line) => (
                            <li key={line}>{line.slice(2)}</li>
                        ))}
                    </ul>
                ) : (
                    <p key={index}>{block}</p>
                );
            })}
        </>
    );
}

function LegalPage({ doc }: { doc: Doc }) {
    const navigator = useNavigator();
    const [language, setLanguage] = useLanguage();
    const sections = Array.from({ length: SECTIONS[doc] }, (_, index) => index + 1);

    useEffect(() => {
        document.title = `${getText(<Tlt id={`legal.${doc}.title`} />)} · Agent Fleet`;
        window.scrollTo(0, 0);
    }, [doc, language]);

    const go = (path: string) => (event: React.MouseEvent) => {
        event.preventDefault();
        navigator.navigate(path);
    };

    const toggleLanguage = () => {
        const next = language === "vi" ? "en" : "vi";
        saveLanguage(next);
        setLanguage(next);
    };

    return (
        <div className="pg-legal">
            <header className="top">
                <div className="top-in">
                    <a className="brand" href="/" onClick={go("/")}>
                        <i aria-hidden="true" />
                        <span>agent_fleet</span>
                    </a>
                    <nav className="links" aria-label="Legal">
                        <a href="/terms" className={doc === "terms" ? "on" : undefined} aria-current={doc === "terms" ? "page" : undefined} onClick={go("/terms")}>
                            <Tlt id="legal.nav.terms" />
                        </a>
                        <a href="/privacy" className={doc === "privacy" ? "on" : undefined} aria-current={doc === "privacy" ? "page" : undefined} onClick={go("/privacy")}>
                            <Tlt id="legal.nav.privacy" />
                        </a>
                        <button type="button" onClick={toggleLanguage}>
                            <Tlt id="legal.language" />
                        </button>
                    </nav>
                </div>
            </header>

            <div className="wrap">
                <nav className="toc" aria-label={getText(<Tlt id="legal.contents" />)}>
                    <span className="lbl"><Tlt id="legal.contents" /></span>
                    {sections.map((n) => (
                        <a key={n} href={`#s${n}`}>
                            <span>{String(n).padStart(2, "0")}</span>
                            <Tlt id={`legal.${doc}.s${n}.title`} />
                        </a>
                    ))}
                </nav>

                <article aria-labelledby="legal-h">
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <span className="lbl"><Tlt id={`legal.${doc}.label`} /></span>
                        <h1 id="legal-h"><Tlt id={`legal.${doc}.title`} /></h1>
                        <span className="meta"><Tlt id="legal.updated" /></span>
                    </div>
                    <p className="intro"><Tlt id={`legal.${doc}.intro`} /></p>
                    {sections.map((n) => (
                        <section key={n} id={`s${n}`} aria-labelledby={`s${n}-h`}>
                            <h2 id={`s${n}-h`}>
                                <span>{String(n).padStart(2, "0")}</span>
                                <Tlt id={`legal.${doc}.s${n}.title`} />
                            </h2>
                            <Body text={getText(<Tlt id={`legal.${doc}.s${n}.body`} />, language)} />
                        </section>
                    ))}
                </article>
            </div>

            <footer className="foot">
                <a href="/" onClick={go("/")}><Tlt id="legal.nav.home" /></a>
                <a href={doc === "terms" ? "/privacy" : "/terms"} onClick={go(doc === "terms" ? "/privacy" : "/terms")}>
                    <Tlt id={doc === "terms" ? "legal.nav.privacy" : "legal.nav.terms"} />
                </a>
            </footer>
        </div>
    );
}

export const TermsPage = () => <LegalPage doc="terms" />;
export const PrivacyPage = () => <LegalPage doc="privacy" />;
