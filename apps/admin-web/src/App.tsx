import { config } from "./config";

//-- Placeholder screen. Screens follow the Agent Fleet design canvas.
export default function App() {
    return (
        <main style={{ padding: 32, fontFamily: "var(--font-mono)" }}>
            <span style={{ color: "var(--ink-muted)", fontSize: 11, letterSpacing: "0.12em" }}>// PLATFORM ADMIN</span>
            <h1 style={{ fontWeight: 500 }}>Agent Fleet · Platform admin</h1>
            <p style={{ color: "var(--ink-faint)" }}>api: {config.API_URL}</p>
        </main>
    );
}
