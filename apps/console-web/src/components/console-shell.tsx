import { getAPI } from "@clairejs/client";
import { getText, Tlt, useLanguage } from "@clairejs/react";
import { Outlet, useNavigator } from "@clairejs/react-web";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Icon, Shell, type ShellNavItem } from "ui";

import { ProjectApi, ProjectStatus, RealtimeEventType, SessionApi, TeamChatApi, TenantApi, TenantMemberRole, UserApi } from "common";

import { startKeySync } from "../helpers/key-sync";
import { startRealtime, useRealtime } from "../helpers/realtime";
import { restoreKeys } from "../helpers/keys";
import { applyTheme, type ConsoleMode, getMode, getSelectedTenant, getTheme, saveLanguage, saveMode, type Theme } from "../helpers/preferences";
import { signOut } from "../helpers/session";
import { useDispatch, useStore } from "../store";
import { BillBanner } from "./bill-banner";
import { ChatPanelProvider } from "./chat-panel";
import { KeyUnlock } from "./key-unlock";
import { Loading } from "./loading";
import { FocusLockedDialog, SignOutDialog } from "./shell-dialogs";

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

//-- Focus Mode's projects (design/focus-mode-plan.md §2): active ones with a PM, most recently active first.
export const useReloadFocusProjects = () => {
    const dispatchProjects = useDispatch((store) => store.focusProjects);

    return useCallback(async () => {
        const list = await getAPI(ProjectApi).listProjects();
        const projects = (list?.projects || [])
            .filter((project) => project.status === ProjectStatus.ACTIVE && !!project.pm)
            .sort((a, b) => (b.lastActivityAt || b.createdAt) - (a.lastActivityAt || a.createdAt));
        await dispatchProjects(projects);
        return projects;
    }, [dispatchProjects]);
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
    const [dialog, setDialog] = useState<"signOut" | "focusLocked">();
    const closeDialog = useCallback(() => setDialog(undefined), []);
    const focusProjects = useStore((store) => store.focusProjects);
    const teamUnread = useStore((store) => store.teamUnread);
    const dispatchUnread = useDispatch((store) => store.teamUnread);
    const reloadFocusProjects = useReloadFocusProjects();
    //-- the mode picked here just now (it is kept on this device per company, helpers/preferences)
    const [picked, setPicked] = useState<{ companyId: string; mode: ConsoleMode }>();
    //-- the company whose Focus Mode was unlocked when the console loaded: one that unlocks later stays in Setup Mode
    //-- until Focus is picked, so the side panel doesn't change under the person
    const [startedReady, setStartedReady] = useState<string>();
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
            if (overview.focus.ready) {
                setStartedReady(overview.id);
                //-- signing in lands on the company page: in Focus Mode, on the projects instead
                const home = ["", "/", "/company"].includes(navigator.getPath());
                if (home && (getMode(overview.id) ?? "focus") === "focus") navigator.navigate("/focus", { replace: true });
            }
        })();
    }, []);

    //-- live events once signed in to a company (the views refetch on them instead of polling)
    const signedIn = !!company;
    useEffect(() => (signedIn ? startRealtime() : undefined), [signedIn]);
    //-- the side menu's badge follows items raised and closed
    //-- and Focus Mode's readiness follows agents and computers being set up
    useRealtime(
        [RealtimeEventType.ATTENTION, RealtimeEventType.COMPUTERS, RealtimeEventType.AGENT_PRESENCE, RealtimeEventType.MEMORY_SETTING],
        () => void reloadCompany(),
        undefined,
        signedIn,
    );

    //-- the mode picked on this device; none yet: Focus Mode if it was unlocked when the console loaded
    const stored = company ? (picked?.companyId === company.id ? picked.mode : getMode(company.id)) : undefined;
    const ready = !!company?.focus.ready;
    const mode: ConsoleMode = ready ? (stored ?? (startedReady === company?.id ? "focus" : "setup")) : "setup";
    const focusing = mode === "focus";
    //-- the project list, loaded in Focus Mode and again when projects are added or removed
    const projectCount = company?.projects;
    useEffect(() => {
        if (focusing) void reloadFocusProjects();
    }, [focusing, projectCount, reloadFocusProjects]);
    //-- and each project's unread team chat messages, again on every message or read
    const reloadUnread = useCallback(async () => {
        const unread = await getAPI(TeamChatApi).unread();
        if (unread) await dispatchUnread(unread.projects);
    }, [dispatchUnread]);
    useEffect(() => {
        if (focusing) void reloadUnread();
    }, [focusing, reloadUnread]);
    useRealtime([RealtimeEventType.TEAM_CHAT], () => void reloadUnread(), undefined, focusing);

    //-- with the key unlocked: endorse new agent keys and give agents access to what they should read
    useEffect(() => (locked === false ? startKeySync() : undefined), [locked]);

    if (!company || locked === undefined) {
        return <div className="af-center"><Loading /></div>;
    }

    if (locked && company.keyFingerprint) {
        return <KeyUnlock company={{ id: company.id, name: company.name, keyFingerprint: company.keyFingerprint }} onUnlocked={() => setLocked(false)} />;
    }

    const attentionOf = new Map(company.attentionByProject.map((entry) => [entry.projectId, entry.count]));
    const unreadOf = new Map((teamUnread || []).map((entry) => [entry.projectId, entry.count]));
    const items: ShellNavItem[] = focusing
        ? (focusProjects || []).map((project) => {
              const chatPath = `/focus/${project.id}`;
              const attentionPath = `${chatPath}/attention`;
              const attention = attentionOf.get(project.id);
              return {
                  key: project.id,
                  icon: "projects",
                  label: project.name,
                  active: path === chatPath,
                  count: path === chatPath ? undefined : unreadOf.get(project.id),
                  onSelect: () => navigator.navigate(chatPath),
                  ...(attention && {
                      children: [
                          {
                              key: `${project.id}/attention`,
                              icon: "warning",
                              label: <Tlt id="focus.nav.attention" />,
                              active: path === attentionPath,
                              count: attention,
                              onSelect: () => navigator.navigate(attentionPath),
                          },
                      ],
                  }),
              };
          })
        : NAV.map((item) => ({
              key: item.key,
              icon: item.icon,
              label: <Tlt id={`shell.nav.${item.key}`} />,
              active: path === item.path || path.startsWith(`${item.path}/`),
              count: item.key === "activities" && company.attention ? company.attention : undefined,
              onSelect: () => navigator.navigate(item.path),
          }));

    const pickMode = (next: ConsoleMode) => {
        if (next === "focus" && !ready) {
            setDialog("focusLocked");
            return;
        }
        saveMode(company.id, next);
        setPicked({ companyId: company.id, mode: next });
        navigator.navigate(next === "focus" ? "/focus" : "/company");
    };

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
            navLabel={getText(<Tlt id={focusing ? "focus.nav.label" : "shell.nav.label"} />)}
            menuLabel={getText(<Tlt id="shell.menu" />)}
            items={items}
            onBrand={() => navigator.navigate(focusing ? "/focus" : "/")}
            footer={
                <div className="af-foot-row">
                    <div className="af-mode" role="group" aria-label={getText(<Tlt id="focus.mode.label" />)}>
                        <button
                            type="button"
                            className={[focusing ? "on" : "", ready ? "" : "locked"].filter(Boolean).join(" ") || undefined}
                            aria-pressed={focusing}
                            aria-haspopup={ready ? undefined : "dialog"}
                            title={ready ? undefined : getText(<Tlt id="focus.mode.lockedHint" />)}
                            onClick={() => pickMode("focus")}>
                            {!ready && <Icon name="lock" size={12} />}
                            <Tlt id="focus.mode.focus" />
                        </button>
                        <button type="button" className={focusing ? undefined : "on"} aria-pressed={!focusing} onClick={() => pickMode("setup")}>
                            <Tlt id="focus.mode.setup" />
                        </button>
                    </div>
                    <span className="af-foot-icons">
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
                        <button
                            type="button"
                            className="af-foot-icon danger"
                            aria-label={getText(<Tlt id="focus.signOut.button" />)}
                            title={getText(<Tlt id="focus.signOut.button" />)}
                            aria-haspopup="dialog"
                            onClick={() => setDialog("signOut")}>
                            <Icon name="signOut" size={18} />
                        </button>
                    </span>
                </div>
            }>
            <ChatPanelProvider>
                <BillBanner />
                <Suspense>
                    <Outlet />
                </Suspense>
            </ChatPanelProvider>
            {dialog === "signOut" && (
                <SignOutDialog
                    company={company.name}
                    onClose={closeDialog}
                    onSignOut={async () => {
                        await signOut();
                        navigator.navigate("/login");
                    }}
                />
            )}
            {dialog === "focusLocked" && <FocusLockedDialog focus={company.focus} onClose={closeDialog} />}
        </Shell>
    );
}
