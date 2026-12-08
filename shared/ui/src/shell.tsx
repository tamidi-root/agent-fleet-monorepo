import { useState, type ReactNode } from "react";

import { Icon, type IconName } from "./icons";

export interface ShellNavItem {
    key: string;
    label: ReactNode;
    icon: IconName;
    active?: boolean;
    count?: number;
    onSelect: () => void;
}

interface Props {
    navLabel: string;
    menuLabel: string;
    items: ShellNavItem[];
    onBrand?: () => void;
    badge?: ReactNode;
    footer: ReactNode;
    children: ReactNode;
}

//-- Sidebar + content (design system · Space and layout). Links are real anchors for keyboard and
//-- middle-click, routed in-app. On a phone the sidebar is a top bar whose menu button opens the nav.
export function Shell({ navLabel, menuLabel, items, onBrand, badge, footer, children }: Props) {
    const [open, setOpen] = useState(false);

    return (
        <div className="af-shell">
            <aside className={open ? "af-aside open" : "af-aside"}>
                <div className="af-top">
                    <a
                        className="af-brand"
                        href="/"
                        onClick={(event) => {
                            setOpen(false);
                            if (onBrand) {
                                event.preventDefault();
                                onBrand();
                            }
                        }}>
                        <i aria-hidden="true" />
                        <span>Agent Team</span>
                    </a>
                    <button type="button" className="af-menu" aria-label={menuLabel} aria-expanded={open} aria-controls="af-drawer" onClick={() => setOpen(!open)}>
                        <Icon name={open ? "close" : "menu"} size={22} />
                    </button>
                </div>
                <div className="af-drawer" id="af-drawer">
                    {badge}
                    <nav className="af-nav" aria-label={navLabel}>
                        {items.map((item) => (
                            <a
                                key={item.key}
                                href="#"
                                className={item.active ? "on" : undefined}
                                aria-current={item.active ? "page" : undefined}
                                onClick={(event) => {
                                    event.preventDefault();
                                    setOpen(false);
                                    item.onSelect();
                                }}>
                                <Icon name={item.icon} size={20} />
                                <span className="af-label">{item.label}</span>
                                {!!item.count && <span className="af-count">{item.count}</span>}
                            </a>
                        ))}
                    </nav>
                    <div className="af-foot">{footer}</div>
                </div>
            </aside>
            <main className="af-main">{children}</main>
        </div>
    );
}
