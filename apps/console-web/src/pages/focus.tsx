import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useCallback, useEffect, useState } from "react";

import { ActivityApi, AgentApi, type AttentionItem, RealtimeEventType } from "common";

import { AttentionCard } from "../components/activities-attention";
import { useReloadCompany, useReloadFocusProjects } from "../components/console-shell";
import { Loading } from "../components/loading";
import { TeamChat } from "../components/team-chat";
import { getFocusProject, saveFocusProject } from "../helpers/preferences";
import { useRealtime } from "../helpers/realtime";
import { useVisualViewportLock } from "../helpers/visual-viewport";
import { useStore } from "../store";

import "./activities.css";
import "./focus.css";

//-- Focus Mode's pages (design/focus-mode-plan.md §2, §3): a project's team chat, and its Need attention items.

//-- /focus: the project last opened on this device, else the most recently active one
export default function FocusPage() {
    const navigator = useNavigator();
    const company = useStore((store) => store.company)!;
    const reloadFocusProjects = useReloadFocusProjects();
    const [none, setNone] = useState(false);

    useEffect(() => {
        (async () => {
            const projects = await reloadFocusProjects();
            const last = getFocusProject(company.id);
            const project = projects.find((item) => item.id === last) || projects[0];
            if (project) navigator.navigate(`/focus/${project.id}`, { replace: true });
            else setNone(true);
        })();
    }, []);

    if (!none) return <Loading />;
    return (
        <div className="pg-focus af-page">
            <div className="empty">
                <h1 className="mono"><Tlt id="focus.empty.title" /></h1>
                <p><Tlt id="focus.empty.body" /></p>
            </div>
        </div>
    );
}

const useFocusProject = () => {
    const navigator = useNavigator();
    const company = useStore((store) => store.company)!;
    const id = String(navigator.getParams().id || "");
    const project = useStore((store) => store.focusProjects)?.find((item) => item.id === id);
    useEffect(() => {
        if (id) saveFocusProject(company.id, id);
    }, [company.id, id]);
    return { id, project };
};

//-- /focus/:id: the project's team chat, the whole height of the window
export function FocusChatPage() {
    const { id, project } = useFocusProject();
    useVisualViewportLock();

    return (
        <div className="pg-focus chat af-page">
            <TeamChat key={id} projectId={id} title={project?.name} />
        </div>
    );
}

//-- /focus/:id/attention: what of this project waits for the tenant owner (the Need attention list, this project only)
export function FocusAttentionPage() {
    const { id, project } = useFocusProject();
    const reloadCompany = useReloadCompany();
    const [items, setItems] = useState<AttentionItem[]>();
    const [avatars, setAvatars] = useState<Map<string, string>>(new Map());

    const load = useCallback(async () => {
        const result = await getAPI(ActivityApi).listAttention();
        if (result) setItems(result.items.filter((item) => item.projectId === id));
    }, [id]);

    useEffect(() => void load(), [load]);
    useEffect(() => {
        void getAPI(AgentApi)
            .listAgents()
            .then((list) => list && setAvatars(new Map(list.agents.flatMap((agent) => (agent.avatarUrl ? [[agent.id, agent.avatarUrl] as const] : [])))));
    }, []);
    useRealtime([RealtimeEventType.ATTENTION], () => void load());

    const onDone = async (updated: AttentionItem, closed: boolean) => {
        setItems((current) => (current || []).flatMap((item) => (item.id !== updated.id ? [item] : closed ? [] : [updated])));
        if (closed) await reloadCompany();
    };

    return (
        <div className="pg-activities af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl">// {project?.name}</span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="focus.attention.title" /></h1>
            </div>
            {items ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <p className="meta" style={{ margin: 0 }}>
                        <Tlt id={items.length ? "focus.attention.intro" : "focus.attention.empty"} />
                    </p>
                    {items.map((item) => <AttentionCard key={item.id} item={item} avatarUrl={item.agentId ? avatars.get(item.agentId) : undefined} onDone={onDone} />)}
                </div>
            ) : (
                <Loading />
            )}
        </div>
    );
}
