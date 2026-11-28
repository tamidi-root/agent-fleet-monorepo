import type { ReactNode } from "react";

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
    items: ShellNavItem[];
    onBrand?: () => void;
    badge?: ReactNode;
    footer: ReactNode;
    children: ReactNode;
}

//-- Sidebar + content (design system · Space and layout). Links are real anchors for keyboard and
//-- middle-click, routed in-app.
export function Shell({ navLabel, items, onBrand, badge, footer, children }: Props) {
    return (
        <div className="af-shell">
            <aside className="af-aside">
                <a
                    className="af-brand"
                    href="/"
                    onClick={(event) => {
                        if (onBrand) {
                            event.preventDefault();
                            onBrand();
                        }
                    }}>
                    <i aria-hidden="true" />
                    <span>agent_fleet</span>
                </a>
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
                                item.onSelect();
                            }}>
                            <Icon name={item.icon} size={18} />
                            {item.label}
                            {!!item.count && <span className="af-count">{item.count}</span>}
                        </a>
                    ))}
                </nav>
                <div className="af-foot">{footer}</div>
            </aside>
            <main className="af-main">{children}</main>
        </div>
    );
}
