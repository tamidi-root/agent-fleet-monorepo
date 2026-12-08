import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useNavigator } from "@clairejs/react-web";
import { useCallback, useEffect, useState } from "react";

import { ActivityApi, AgentApi, type AttentionItem, RealtimeEventType } from "common";

import { AttentionCard } from "../components/activities-attention";
import { ActivityFeedList } from "../components/activities-feed";
import { CompanyTasks } from "../components/company-tasks";
import { useReloadCompany } from "../components/console-shell";
import { useRealtime } from "../helpers/realtime";
import { useStore } from "../store";

import "./activities.css";

type Tab = "need" | "all" | "tasks";
const TABS: Tab[] = ["need", "all", "tasks"];

export default function ActivitiesPage() {
    const company = useStore((store) => store.company)!;
    const reloadCompany = useReloadCompany();
    const navigator = useNavigator();
    const asked = navigator.getQueries().tab;
    const [tab, setTab] = useState<Tab>(TABS.find((value) => value === asked) || "need");
    const [items, setItems] = useState<AttentionItem[]>();

    //-- what is open now, marked read for this member
    const load = useCallback(async () => {
        const result = await getAPI(ActivityApi).listAttention();
        if (result) setItems(result.items);
        await getAPI(ActivityApi).markAttentionSeen();
        await reloadCompany();
    }, [reloadCompany]);

    useEffect(() => void load(), [load]);
    //-- the agents' pictures, by id (attention items and activities carry only the id and name)
    const [avatars, setAvatars] = useState<Map<string, string>>(new Map());
    useEffect(() => {
        void getAPI(AgentApi)
            .listAgents()
            .then((list) => list && setAvatars(new Map(list.agents.flatMap((agent) => (agent.avatarUrl ? [[agent.id, agent.avatarUrl] as const] : [])))));
    }, []);
    useRealtime([RealtimeEventType.ATTENTION], () => void load());

    const onDone = async (updated: AttentionItem, closed: boolean) => {
        setItems((current) => (current || []).flatMap((item) => (item.id !== updated.id ? [item] : closed ? [] : [updated])));
        closed && (await reloadCompany());
    };

    const count = items?.length ?? company.attention;

    return (
        <div className="pg-activities af-page">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl">// {company.name}</span>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="activities.title" /></h1>
            </div>

            <div>
                <div className="tabs" role="tablist" aria-label={getText(<Tlt id="activities.tabs.label" />)}>
                    <button type="button" role="tab" className={`tab ${tab === "need" ? "sel" : ""}`} aria-selected={tab === "need"} onClick={() => setTab("need")}>
                        <Tlt id="activities.tabs.need" />
                        {count > 0 && <span className="cnt">{count}</span>}
                    </button>
                    <button type="button" role="tab" className={`tab ${tab === "all" ? "sel" : ""}`} aria-selected={tab === "all"} onClick={() => setTab("all")}>
                        <Tlt id="activities.tabs.all" />
                    </button>
                    <button type="button" role="tab" className={`tab ${tab === "tasks" ? "sel" : ""}`} aria-selected={tab === "tasks"} onClick={() => setTab("tasks")}>
                        <Tlt id="activities.tabs.tasks" />
                    </button>
                </div>
                <div role="tabpanel" style={{ paddingTop: 20 }}>
                    {tab === "need" && items && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                            <p className="meta" style={{ margin: 0 }}>
                                <Tlt id={items.length ? "activities.need.intro" : "activities.need.empty"} />
                            </p>
                            {items.map((item) => <AttentionCard key={item.id} item={item} avatarUrl={item.agentId ? avatars.get(item.agentId) : undefined} onDone={onDone} />)}
                        </div>
                    )}
                    {tab === "all" && <ActivityFeedList avatars={avatars} />}
                    {tab === "tasks" && <CompanyTasks />}
                </div>
            </div>
        </div>
    );
}
