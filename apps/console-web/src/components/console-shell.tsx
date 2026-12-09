import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { Outlet, useNavigator } from "@clairejs/react-web";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Icon, Shell, type ShellNavItem } from "ui";

import { RealtimeEventType, SessionApi, TenantApi, TenantMemberRole, UserApi } from "common";

import { startKeySync } from "../helpers/key-sync";
import { startRealtime, useRealtime } from "../helpers/realtime";
import { restoreKeys } from "../helpers/keys";
import { applyTheme, getSelectedTenant, getTheme, saveLanguage, type Theme } from "../helpers/preferences";
import { signOut } from "../helpers/session";
import { useDispatch, useStore } from "../store";
import { BillBanner } from "./bill-banner";
import { ChatPanelProvider } from "./chat-panel";
import { KeyUnlock } from "./key-unlock";
import { Loading } from "./loading";

const NAV = [
    { key: "company", path: "/company", icon: "company" },
    { key: "computers", path: "/computers", icon: "computers" },
    { key: "team", path: "/team", icon: "team" },
    { key: "projects", path: "/projects", icon: "projects" },
    { key: "knowledge", path: "/knowledge", icon: "knowledge" },
    { key: "connectors", path: "/connectors", icon: "connectors" },
    { key: "activities", path: "/activities", icon: "activities" },
    { key: "billing", path: "/billing", icon: "billing" },
] as const;

//-- Reload the selected company's overview (counts, setup) after a change.
//-- whether the signed-in user owns the selected company (owner-only actions: connectors, assignments)
export const useIsOwner = () => {
    const company = useStore((store) => store.company);
    const me = useStore((store) => store.me);
    return !!company && me?.companies.find((item) => item.id === company.id)?.role === TenantMemberRole.OWNER;
};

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
    const me = useStore((store) => store.me);
    const dispatchMe = useDispatch((store) => store.me);
    const [language, setLanguage] = useLanguage();
    const [theme, setTheme] = useState<Theme>(getTheme());
    //-- whether this device still has to unlock the company key; unknown until checked
    const [locked, setLocked] = useState<boolean>();
    const [signingOut, setSigningOut] = useState(false);
    const path = navigator.getPath();

    useEffect(() => {
        (async () => {
            if (!(await getAPI(SessionApi).hasSession()) || !getSelectedTenant()) {
                navigator.navigate("/login", { replace: true });
                return;
            }
            const [overview, current] = await Promise.all([reloadCompany(), me ? Promise.resolve(undefined) : getAPI(UserApi).getCurrentUser().catch(() => undefined)]);
            //-- a full load (not through sign-in): who is signed in, for the owner-only actions
            if (current) await dispatchMe(current);
            if (!overview) return;
            //-- every company sets up its key at onboarding; content needs it unlocked on this device
            if (!overview.keyFingerprint) {
                navigator.navigate("/welcome/key", { replace: true });
                return;
            }
            setLocked(!(await restoreKeys(overview.id, overview.keyFingerprint)));
        })();
    }, []);

    //-- live events once signed in to a company (the views refetch on them instead of polling)
    const signedIn = !!company;
    useEffect(() => (signedIn ? startRealtime() : undefined), [signedIn]);
    //-- the side menu's badge follows items raised and closed
    useRealtime([RealtimeEventType.ATTENTION], () => void reloadCompany(), undefined, signedIn);

    //-- with the key unlocked: endorse new agent keys and give agents access to what they should read
    useEffect(() => (locked === false ? startKeySync() : undefined), [locked]);

    if (!company || locked === undefined) {
        return <div className="af-center"><Loading /></div>;
    }

    if (locked && company.keyFingerprint) {
        return <KeyUnlock company={{ id: company.id, name: company.name, keyFingerprint: company.keyFingerprint }} onUnlocked={() => setLocked(false)} />;
    }

    const items: ShellNavItem[] = NAV.map((item) => ({
        key: item.key,
        icon: item.icon,
        label: <Tlt id={`shell.nav.${item.key}`} />,
        active: path === item.path || path.startsWith(`${item.path}/`),
        count: item.key === "activities" && company.attention ? company.attention : undefined,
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
            menuLabel={getText(<Tlt id="shell.menu" />)}
            items={items}
            onBrand={() => navigator.navigate("/")}
            footer={
                <div className="af-foot-row">
                    <button
                        type="button"
                        className="af-foot-link"
                        disabled={signingOut}
                        aria-busy={signingOut}
                        onClick={async () => {
                            if (signingOut) return;
                            setSigningOut(true);
                            try {
                                await signOut();
                                navigator.navigate("/login");
                            } finally {
                                setSigningOut(false);
                            }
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
            <ChatPanelProvider>
                <BillBanner />
                <Suspense>
                    <Outlet />
                </Suspense>
            </ChatPanelProvider>
        </Shell>
    );
}
