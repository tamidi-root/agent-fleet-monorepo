import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { Outlet, useNavigator } from "@clairejs/react-web";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Icon, Shell, type ShellNavItem } from "ui";

import { SessionApi, TenantApi } from "common";

import { applyTheme, getSelectedTenant, getTheme, saveLanguage, type Theme } from "../helpers/preferences";
import { signOut } from "../helpers/session";
import { useDispatch, useStore } from "../store";
import { Loading } from "./loading";

const NAV = [
    { key: "company", path: "/company", icon: "company" },
    { key: "projects", path: "/projects", icon: "projects" },
    { key: "team", path: "/team", icon: "team" },
    { key: "activities", path: "/activities", icon: "activities" },
] as const;

//-- Reload the selected company's overview (counts, setup) after a change.
export const useReloadCompany = () => {
    const dispatchCompany = useDispatch((store) => store.company);

    return useCallback(async () => {
        const overview = await getAPI(TenantApi).getOverview();
        if (overview) {
            await dispatchCompany(overview);
        }
        return overview;
    }, [dispatchCompany]);
};

//-- Layout for the signed-in company console: needs a session and a selected company.
export default function ConsoleShell() {
    const navigator = useNavigator();
    const company = useStore((store) => store.company);
    const reloadCompany = useReloadCompany();
    const [language, setLanguage] = useLanguage();
    const [theme, setTheme] = useState<Theme>(getTheme());
    const path = navigator.getPath();

    useEffect(() => {
        (async () => {
            if (!(await getAPI(SessionApi).hasSession()) || !getSelectedTenant()) {
                navigator.navigate("/login", { replace: true });
                return;
            }
            await reloadCompany();
        })();
    }, []);

    if (!company) {
        return <div className="af-center"><Loading /></div>;
    }

    const items: ShellNavItem[] = NAV.map((item) => ({
        key: item.key,
        icon: item.icon,
        label: <Tlt id={`shell.nav.${item.key}`} />,
        active: path === item.path || path.startsWith(`${item.path}/`),
        count: item.key === "activities" ? company.attention : undefined,
        onSelect: () => navigator.navigate(item.path),
    }));

    const toggleTheme = () => {
        const next = theme === "dark" ? "light" : "dark";
        applyTheme(next);
        setTheme(next);
    };

    const toggleLanguage = () => {
        const next = language === "vi" ? "en" : "vi";
        saveLanguage(next);
        setLanguage(next);
    };

    return (
        <Shell
            navLabel={getText(<Tlt id="shell.nav.label" />)}
            items={items}
            onBrand={() => navigator.navigate("/")}
            footer={
                <div className="af-foot-row">
                    <button
                        type="button"
                        className="af-foot-link"
                        onClick={async () => {
                            await signOut();
                            navigator.navigate("/login");
                        }}>
                        <Icon name="signOut" size={18} />
                        <Tlt id="shell.signOut" />
                    </button>
                    <button
                        type="button"
                        className="af-foot-icon"
                        aria-label={getText(<Tlt id={theme === "dark" ? "shell.theme.toLight" : "shell.theme.toDark"} />)}
                        title={getText(<Tlt id={theme === "dark" ? "shell.theme.light" : "shell.theme.dark"} />)}
                        onClick={toggleTheme}>
                        <Icon name={theme === "dark" ? "moon" : "sun"} />
                    </button>
                    <button
                        type="button"
                        className="af-foot-icon"
                        style={{ width: "auto", padding: "0 10px" }}
                        aria-label={getText(<Tlt id="shell.language.switch" />)}
                        title={getText(<Tlt id="shell.language.other" />)}
                        onClick={toggleLanguage}>
                        {language === "vi" ? "VI" : "EN"}
                    </button>
                </div>
            }>
            <Suspense>
                <Outlet />
            </Suspense>
        </Shell>
    );
}
