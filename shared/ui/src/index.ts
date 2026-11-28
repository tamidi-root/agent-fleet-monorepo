//-- Agent Fleet design system tokens ("Construct" dark theme). Components come later.
export const tokens = {
    color: {
        bg000: "#050806",
        bg100: "#0A0F0B",
        bg200: "#101812",
        bg300: "#16211A",
        line100: "#1C2B21",
        line200: "#457353",
        ink: "#D7FFE0",
        inkMuted: "#8FB89A",
        inkFaint: "#5E8A6B",
        signal: "#00FF41",
        signalHover: "#5CFF83",
        onSignal: "#031206",
        signalTint: "#0B2A14",
        cyan: "#4CE0FF",
        cyanTint: "#062530",
        amber: "#FFB020",
        amberTint: "#2A1F06",
        danger: "#FF5C6C",
        dangerTint: "#2B0D11",
    },
    font: {
        mono: '"JetBrains Mono", ui-monospace, monospace',
        sans: "Inter, system-ui, sans-serif",
    },
    radius: { sm: "2px", md: "4px", pill: "999px" },
} as const;
