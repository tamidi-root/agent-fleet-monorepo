import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { Outlet, useNavigator } from "@clairejs/react-web";
import { Suspense, useEffect, useState } from "react";
import { Icon, Shell, type ShellNavItem } from "ui";

import { AdminSessionApi } from "common";

import { applyTheme, getTheme, saveLanguage, type Theme } from "../helpers/preferences";
import { signOut } from "../helpers/session";
import { useDispatch, useStore } from "../store";

const NAV = [
    { key: "overview", path: "/", icon: "overview" },
    { key: "tenants", path: "/tenants", icon: "company" },
    { key: "skills", path: "/skills", icon: "skills" },
    { key: "settings", path: "/settings", icon: "settings" },
] as const;

//-- Layout for the platform admin: needs an admin session (SystemSetting.ADMIN_EMAIL).
export default function AdminShell() {
    const navigator = useNavigator();
    const admin = useStore((store) => store.admin);
    const dispatchAdmin = useDispatch((store) => store.admin);
    const [language, setLanguage] = useLanguage();
    const [theme, setTheme] = useState<Theme>(getTheme());
    const path = navigator.getPath();

    useEffect(() => {
        (async () => {
            const api = getAPI(AdminSessionApi);
            if (!(await api.hasSession())) {
                navigator.navigate("/login", { replace: true });
                return;
            }
            const session = await api.getSession();
            if (session) {
                await dispatchAdmin(session);
            }
        })();
    }, []);

    if (!admin) {
        return <div className="af-center">…</div>;
    }

    const items: ShellNavItem[] = NAV.map((item) => ({
        key: item.key,
        icon: item.icon,
        label: <Tlt id={`shell.nav.${item.key}`} />,
        active: item.path === "/" ? path === "/" : path === item.path || path.startsWith(`${item.path}/`),
        onSelect: () => navigator.navigate(item.path),
    }));

    return (
        <Shell
            navLabel={getText(<Tlt id="shell.nav.label" />)}
            items={items}
            onBrand={() => navigator.navigate("/")}
            badge={
                <span className="af-admin-badge">
                    <Tlt id="shell.badge" />
                </span>
            }
            footer={
                <>
                    <div className="af-who">
                        <span>{admin.email}</span>
                        <span><Tlt id="shell.role" /></span>
                    </div>
                    <div className="af-foot-row">
                        <button
                            type="button"
                            className="af-foot-link"
                            onClick={async () => {
                                await signOut();
                                await dispatchAdmin(undefined);
                                navigator.navigate("/login");
                            }}>
                            <Icon name="signOut" size={18} />
                            <Tlt id="shell.signOut" />
                        </button>
                        <button
                            type="button"
                            className="af-foot-icon"
                            aria-label={getText(<Tlt id={theme === "dark" ? "shell.theme.toLight" : "shell.theme.toDark"} />)}
                            onClick={() => {
                                const next = theme === "dark" ? "light" : "dark";
                                applyTheme(next);
                                setTheme(next);
                            }}>
                            <Icon name={theme === "dark" ? "moon" : "sun"} />
                        </button>
                        <button
                            type="button"
                            className="af-foot-icon"
                            style={{ width: "auto", padding: "0 10px" }}
                            aria-label={getText(<Tlt id="shell.language.switch" />)}
                            onClick={() => {
                                const next = language === "vi" ? "en" : "vi";
                                saveLanguage(next);
                                setLanguage(next);
                            }}>
                            {language === "vi" ? "VI" : "EN"}
                        </button>
                    </div>
                </>
            }>
            <Suspense>
                <Outlet />
            </Suspense>
        </Shell>
    );
}
