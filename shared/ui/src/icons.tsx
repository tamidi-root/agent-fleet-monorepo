//-- Line icons from the design canvas: 1.5px stroke, square caps, 24 grid (design system · Iconography).
const PATHS = {
    company: "M3 21V7l6-4 6 4v14M15 11h6v10M7 9h4M7 13h4M7 17h4",
    projects: "M3 7h7l2 2h9v11H3z",
    knowledge: "M4 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4zM20 4h-6a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h7z",
    team: "M9 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM3 20v-1a6 6 0 0 1 12 0v1M16 5a3 3 0 0 1 0 6M21 20v-1a5 5 0 0 0-3-4.6",
    activities: "M3 12h4l3-7 4 14 3-7h4",
    computers: "M3 4h18v12H3zM8 20h8M12 16v4",
    billing: "M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6M9 16h3",
    connectors: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
    attach: "M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8",
    overview: "M3 3h8v8H3zM13 3h8v5h-8zM13 10h8v11h-8zM3 13h8v8H3z",
    skills: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
    settings:
        "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1",
    signOut: "M15 4h5v16h-5M10 8l-4 4 4 4M6 12h11",
    moon: "M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z",
    sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
    arrow: "M5 12h14M13 6l6 6-6 6",
    lock: "M6 11h12v10H6zM9 11V7a3 3 0 0 1 6 0v4",
    edit: "M14 4l6 6-10 10H4v-6z",
    check: "M4 12l5 5L20 6",
    close: "M6 6l12 12M18 6L6 18",
    plus: "M12 5v14M5 12h14",
    file: "M14 3H6v18h12V7zM14 3v4h4",
    download: "M12 4v11M7 10l5 5 5-5M5 20h14",
    refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, strokeWidth = 1.5 }: { name: IconName; size?: number; strokeWidth?: number }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="square"
            aria-hidden="true">
            <path d={PATHS[name]} />
        </svg>
    );
}
