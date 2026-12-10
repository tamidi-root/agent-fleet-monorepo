import { getAPI } from "@clairejs/client";
import { getText, Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";
import { Fields, Linked } from "ui";

import {
    type AgentChannelAccess,
    AgentChannelApi,
    type AgentChannelInfo,
    AgentChannelProvider,
    AgentChannelScope,
    AgentChannelStatus,
    type AgentDetail,
    checkChannelAccess,
    checkChannelSecret,
    GOOGLE_CHAT_CONFIG_URL,
    googleChatSetupScript,
    LARK_BOT_EVENT,
    LARK_BOT_SCOPES,
    LARK_DOMAINS,
    listValues,
    ProjectApi,
    randomBytes,
    RealtimeEventType,
    Role,
    slackManifest,
    TELEGRAM_BOTFATHER,
    toBase64Url,
} from "common";

import googleChat from "../assets/connectors/google-chat.svg";
import lark from "../assets/connectors/lark.svg";
import slack from "../assets/connectors/slack.svg";
import telegram from "../assets/connectors/telegram.svg";
import { notify } from "../helpers/notify";
import { openAgentChannelAccess, sealAgentChannel, sealAgentChannelAccess } from "../helpers/project-content";
import { useRealtime } from "../helpers/realtime";
import { ProjectsDialog } from "./projects-common";
import { ConfirmDialog } from "./projects-dialogs";
import { TagInput } from "./tag-input";

//-- An agent's own Slack, Lark, Telegram and Google Chat apps (design/chat-socket-plan.md §9.2, §11.5, §13.5): each a bot named as the
//-- agent, for all its projects or some of them. A Telegram bot can be reached by anyone, so it also says who may write
//-- to it (§11.2a), sealed like the credentials but read back here to edit. The tenant owner sets them up; the credentials are sealed here for the company key, and
//-- key sync adds the agent's key. The agent's computer connects and reports how it went.

const LOGOS: Record<AgentChannelProvider, string> = { [AgentChannelProvider.SLACK]: slack, [AgentChannelProvider.LARK]: lark, [AgentChannelProvider.TELEGRAM]: telegram, [AgentChannelProvider.GOOGLE_CHAT]: googleChat };
const FIELDS: Record<AgentChannelProvider, string[]> = {
    [AgentChannelProvider.SLACK]: ["botToken", "appToken"],
    [AgentChannelProvider.LARK]: ["appId", "appSecret"],
    [AgentChannelProvider.TELEGRAM]: ["botToken"],
    [AgentChannelProvider.GOOGLE_CHAT]: ["subscription", "serviceAccountKey"],
};
const ACCESS_FIELDS = ["allowedUsers", "allowedChats"] as const;
const limited = (access?: AgentChannelAccess) => !!access && (access.allowedUsers.length > 0 || access.allowedChats.length > 0);
const BADGES: Record<AgentChannelStatus, string> = { [AgentChannelStatus.PENDING]: "pend", [AgentChannelStatus.CONNECTED]: "okb", [AgentChannelStatus.FAILED]: "stuck" };

type Project = { id: string; name: string };

export function AgentChannels({ agent, owner }: { agent: AgentDetail; owner: boolean }) {
    const [channels, setChannels] = useState<AgentChannelInfo[]>();
    const [projects, setProjects] = useState<Project[]>([]);
    const [editing, setEditing] = useState<{ provider: AgentChannelProvider; channel?: AgentChannelInfo }>();
    const [removing, setRemoving] = useState<AgentChannelInfo>();
    const [accesses, setAccesses] = useState<Record<string, AgentChannelAccess | undefined>>({});

    //-- reloaded when the platform says they changed (the agent's computer reports) and after a save here
    const [changes, setChanges] = useState(0);
    const reload = () => setChanges((count) => count + 1);
    useRealtime([RealtimeEventType.AGENT_CHANNELS], reload, agent.id);
    useEffect(() => {
        let stopped = false;
        void (async () => {
            const result = await getAPI(AgentChannelApi).listChannels(agent.id);
            if (stopped) return;
            setChannels(result?.channels || []);
            //-- who may write to each bot, to say on its row whether it is limited
            const opened = await Promise.all((result?.channels || []).map(async (channel) => [channel.id, await openAgentChannelAccess(agent.id, channel.ref, channel.access)] as const));
            if (!stopped) setAccesses(Object.fromEntries(opened));
        })();
        return () => {
            stopped = true;
        };
    }, [agent.id, changes]);
    useEffect(() => {
        void (async () => {
            const all = (await getAPI(ProjectApi).listProjects())?.projects || [];
            const mine = agent.role === Role.SECRETARY ? all : all.filter((project) => project.pm?.id === agent.id || project.engineers.some((engineer) => engineer.id === agent.id));
            setProjects(mine.map((project) => ({ id: project.id, name: project.name })));
        })();
    }, [agent.id, agent.role]);

    const projectsOf = (channel: AgentChannelInfo) =>
        channel.scope === AgentChannelScope.ALL_PROJECTS
            ? getText(<Tlt id="team.detail.comms.allProjects" />)
            : projects.filter((project) => channel.projectIds.includes(project.id)).map((project) => project.name).join(", ") || getText(<Tlt id="team.detail.comms.noProjects" />);

    const remove = async () => {
        if (!removing) return;
        const result = await getAPI(AgentChannelApi).removeChannel(agent.id, removing.id);
        if (result) setChannels(result.channels);
        setRemoving(undefined);
    };

    return (
        <section className="card" aria-labelledby="g-apps">
            <div className="ch">
                <h2 id="g-apps" className="lbl" style={{ margin: 0 }}><Tlt id="team.detail.comms.apps" /></h2>
                {owner && (
                    <div style={{ display: "flex", gap: 8 }}>
                        <button className="btn ghost sm" type="button" onClick={() => setEditing({ provider: AgentChannelProvider.SLACK })}><Tlt id="team.detail.comms.addSlack" /></button>
                        <button className="btn ghost sm" type="button" onClick={() => setEditing({ provider: AgentChannelProvider.LARK })}><Tlt id="team.detail.comms.addLark" /></button>
                        <button className="btn ghost sm" type="button" onClick={() => setEditing({ provider: AgentChannelProvider.TELEGRAM })}><Tlt id="team.detail.comms.addTelegram" /></button>
                        <button className="btn ghost sm" type="button" onClick={() => setEditing({ provider: AgentChannelProvider.GOOGLE_CHAT })}><Tlt id="team.detail.comms.addGoogleChat" /></button>
                    </div>
                )}
            </div>
            {channels && !channels.length && <span className="help"><Tlt id="team.detail.comms.appsEmpty" data={{ name: agent.name }} /></span>}
            {channels?.map((channel) => (
                <div className="row" key={channel.id}>
                    <span className="ico" aria-hidden="true"><img src={LOGOS[channel.provider]} width={18} height={18} alt="" /></span>
                    <div style={{ flex: "1 1 240px" }}>
                        <div style={{ fontWeight: 600 }}>
                            {channel.handle || <Tlt id={`team.detail.comms.provider.${channel.provider}`} />}
                            {channel.workspace && <span className="meta"> · {channel.workspace}</span>}
                        </div>
                        <div className="meta">
                            {projectsOf(channel)}
                            {limited(accesses[channel.id]) && <> · <Tlt id="team.detail.comms.limited" /></>}
                        </div>
                    </div>
                    <span className={`b ${BADGES[channel.status]}`}>
                        <span className="d" />
                        <Tlt id={`team.detail.comms.status.${channel.status}`} />
                        {channel.status === AgentChannelStatus.FAILED && channel.error && <span>· {channel.error}</span>}
                    </span>
                    {owner && (
                        <div style={{ display: "flex", gap: 8 }}>
                            <button className="btn ghost sm" type="button" onClick={() => setEditing({ provider: channel.provider, channel })}><Tlt id="team.edit" /></button>
                            <button className="btn danger sm" type="button" onClick={() => setRemoving(channel)}><Tlt id="team.detail.comms.remove" /></button>
                        </div>
                    )}
                </div>
            ))}
            {editing && (
                <ChannelDialog
                    agent={agent}
                    provider={editing.provider}
                    channel={editing.channel}
                    access={editing.channel && accesses[editing.channel.id]}
                    projects={projects}
                    onClose={() => setEditing(undefined)}
                    onDone={() => {
                        setEditing(undefined);
                        reload();
                    }}
                />
            )}
            {removing && (
                <ConfirmDialog
                    label={<Tlt id="team.detail.comms.apps" />}
                    title={<Tlt id="team.detail.comms.removeTitle" data={{ provider: getText(<Tlt id={`team.detail.comms.provider.${removing.provider}`} />) }} />}
                    body={<Tlt id="team.detail.comms.removeBody" data={{ name: agent.name, provider: getText(<Tlt id={`team.detail.comms.provider.${removing.provider}`} />) }} />}
                    confirm={<Tlt id="team.detail.comms.remove" />}
                    onConfirm={remove}
                    onClose={() => setRemoving(undefined)}
                />
            )}
        </section>
    );
}

function ChannelDialog({
    agent,
    provider,
    channel,
    access,
    projects,
    onClose,
    onDone,
}: {
    agent: AgentDetail;
    provider: AgentChannelProvider;
    channel?: AgentChannelInfo;
    access?: AgentChannelAccess;
    projects: Project[];
    onClose: () => void;
    onDone: () => void;
}) {
    const [values, setValues] = useState<Record<string, string>>({
        domain: LARK_DOMAINS[0],
        allowedUsers: access?.allowedUsers.join("\n") || "",
        allowedChats: access?.allowedChats.join("\n") || "",
    });
    const [scope, setScope] = useState(channel?.scope || AgentChannelScope.ALL_PROJECTS);
    const [projectIds, setProjectIds] = useState<string[]>(channel?.projectIds || []);
    const [saving, setSaving] = useState(false);
    const providerName = getText(<Tlt id={`team.detail.comms.provider.${provider}`} />);

    //-- editing: empty credential fields keep the current ones
    const entered = FIELDS[provider].some((field) => values[field]?.trim());
    const checked = checkChannelSecret(provider, values);
    const credentialWrong = entered || !channel ? ("field" in checked ? checked.field : undefined) : undefined;
    //-- who may write to the bot: Telegram only (Slack and Lark bots stay in their workspace)
    const limits = provider === AgentChannelProvider.TELEGRAM;
    const accessChecked = checkChannelAccess({ allowedUsers: values.allowedUsers, allowedChats: values.allowedChats });
    const wrong = credentialWrong || (limits && "field" in accessChecked ? accessChecked.field : undefined);
    const ready = !wrong && (scope === AgentChannelScope.ALL_PROJECTS || projectIds.length > 0);

    const set = (field: string, value: string) => setValues({ ...values, [field]: value });
    const toggleProject = (id: string) => setProjectIds(projectIds.includes(id) ? projectIds.filter((item) => item !== id) : [...projectIds, id]);

    const copyManifest = async () => {
        await navigator.clipboard.writeText(JSON.stringify(slackManifest(agent.name), null, 2));
        notify({ message: getText(<Tlt id="team.detail.comms.slack.copied" />), kind: "ok" });
    };

    const copyScript = async () => {
        await navigator.clipboard.writeText(googleChatSetupScript(agent.name));
        notify({ message: getText(<Tlt id="team.detail.comms.gchat.copied" />), kind: "ok" });
    };

    const save = async () => {
        if (!ready || saving) return;
        setSaving(true);
        try {
            const api = getAPI(AgentChannelApi);
            const chosen = scope === AgentChannelScope.PROJECTS ? projectIds : undefined;
            const sealAccess = (ref: string) => (limits && "access" in accessChecked ? sealAgentChannelAccess(agent.id, ref, accessChecked.access) : undefined);
            if (channel) {
                const secret = entered && "secret" in checked ? await sealAgentChannel(agent.id, channel.ref, checked.secret) : undefined;
                const sealed = await sealAccess(channel.ref);
                const updated = await api.updateChannel(agent.id, channel.id, { scope, projectIds: chosen, ...(secret && { secret }), ...(sealed && { access: sealed }) });
                if (updated) onDone();
            } else if ("secret" in checked) {
                const ref = toBase64Url(randomBytes(16)).slice(0, 22);
                const sealed = await sealAccess(ref);
                const created = await api.createChannel(agent.id, { ref, provider, scope, projectIds: chosen, secret: await sealAgentChannel(agent.id, ref, checked.secret), ...(sealed && { access: sealed }) });
                if (created) onDone();
            }
        } finally {
            setSaving(false);
        }
    };

    const field = (key: string, placeholder: string, secret?: boolean) => (
        <div className="f" key={key}>
            <label className="lbl" htmlFor={`ac-${key}`}><Tlt id={`team.detail.comms.field.${key}`} /></label>
            <input
                className="in"
                id={`ac-${key}`}
                type={secret ? "password" : "text"}
                autoComplete="off"
                value={values[key] || ""}
                placeholder={placeholder}
                onChange={(event) => set(key, event.target.value)}
                style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 13 }}
            />
            {wrong === key && values[key]?.trim() && (
                <span className="help" style={{ color: "var(--danger)" }}>
                    <Tlt id={provider === AgentChannelProvider.TELEGRAM ? `team.detail.comms.invalid.telegram.${key}` : `team.detail.comms.invalid.${key}`} />
                </span>
            )}
        </div>
    );

    return (
        <ProjectsDialog labelledBy="ac-h" width={640} onClose={onClose}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="lbl"><Tlt id="team.detail.comms.apps" /></span>
                <h2 id="ac-h" className="mono" style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 500 }}>
                    <Tlt id={channel ? "team.detail.comms.editTitle" : "team.detail.comms.addTitle"} data={{ provider: providerName, name: agent.name }} />
                </h2>
            </div>
            {!channel && provider === AgentChannelProvider.SLACK && (
                <>
                    <ol className="help" style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>
                        {[1, 2, 3, 4].map((step) => <li key={step}><Linked text={getText(<Tlt id={`team.detail.comms.slack.step${step}`} data={{ name: agent.name }} />)} /></li>)}
                    </ol>
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <button className="btn secondary" type="button" onClick={copyManifest}><Tlt id="team.detail.comms.slack.copy" /></button>
                    </div>
                </>
            )}
            {!channel && provider === AgentChannelProvider.LARK && (
                <ol className="help" style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>
                    {[1, 2, 3].map((step) => <li key={step}><Linked text={getText(<Tlt id={`team.detail.comms.lark.step${step}`} data={{ name: agent.name, console: `${values.domain}/app` }} />)} /></li>)}
                    <li>
                        <Tlt id="team.detail.comms.lark.step4" />
                        <pre className="code">{LARK_BOT_SCOPES.join("\n")}</pre>
                    </li>
                    {[5, 6].map((step) => <li key={step}><Tlt id={`team.detail.comms.lark.step${step}`} data={{ name: agent.name, event: LARK_BOT_EVENT }} /></li>)}
                </ol>
            )}
            {!channel && provider === AgentChannelProvider.GOOGLE_CHAT && (
                <ol className="help" style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>
                    <li><Linked text={getText(<Tlt id="team.detail.comms.gchat.step1" data={{ name: agent.name }} />)} /></li>
                    <li>
                        <Tlt id="team.detail.comms.gchat.step2" data={{ name: agent.name }} />
                        <pre className="code">{googleChatSetupScript(agent.name)}</pre>
                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                            <button className="btn secondary" type="button" onClick={copyScript}><Tlt id="team.detail.comms.gchat.copy" /></button>
                        </div>
                    </li>
                    <li>
                        <Linked
                            text={getText(
                                <Tlt
                                    id="team.detail.comms.gchat.step3"
                                    data={{ name: agent.name, config: GOOGLE_CHAT_CONFIG_URL, avatar: agent.avatarUrl || getText(<Tlt id="team.detail.comms.gchat.noAvatar" />) }}
                                />,
                            )}
                        />
                    </li>
                    {[4, 5].map((step) => <li key={step}><Tlt id={`team.detail.comms.gchat.step${step}`} data={{ name: agent.name }} /></li>)}
                </ol>
            )}
            {!channel && provider === AgentChannelProvider.TELEGRAM && (
                <ol className="help" style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>
                    {[1, 2, 3, 4, 5].map((step) => <li key={step}><Linked text={getText(<Tlt id={`team.detail.comms.telegram.step${step}`} data={{ name: agent.name, botfather: TELEGRAM_BOTFATHER }} />)} /></li>)}
                </ol>
            )}
            <Fields busy={saving}>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {provider === AgentChannelProvider.TELEGRAM && field("botToken", "123456789:AA…", true)}
                {provider === AgentChannelProvider.GOOGLE_CHAT && (
                    <>
                        {field("subscription", "projects/…/subscriptions/agent-chat-pull")}
                        <div className="f">
                            <label className="lbl" htmlFor="ac-serviceAccountKey"><Tlt id="team.detail.comms.field.serviceAccountKey" /></label>
                            <textarea
                                className="in"
                                id="ac-serviceAccountKey"
                                rows={5}
                                autoComplete="off"
                                spellCheck={false}
                                value={values.serviceAccountKey || ""}
                                placeholder={'{ "type": "service_account", … }'}
                                onChange={(event) => set("serviceAccountKey", event.target.value)}
                                style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 13 }}
                            />
                            {wrong === "serviceAccountKey" && values.serviceAccountKey?.trim() && (
                                <span className="help" style={{ color: "var(--danger)" }}><Tlt id="team.detail.comms.invalid.serviceAccountKey" /></span>
                            )}
                        </div>
                    </>
                )}
                {provider === AgentChannelProvider.SLACK && [field("botToken", "xoxb-…", true), field("appToken", "xapp-…", true)]}
                {provider === AgentChannelProvider.LARK && (
                    <>
                        <div className="f">
                            <label className="lbl" htmlFor="ac-domain"><Tlt id="team.detail.comms.field.domain" /></label>
                            <select className="in" id="ac-domain" value={values.domain} onChange={(event) => set("domain", event.target.value)}>
                                {LARK_DOMAINS.map((domain) => <option key={domain} value={domain}>{domain}</option>)}
                            </select>
                        </div>
                        {field("appId", "cli_…")}
                        {field("appSecret", "", true)}
                    </>
                )}
                {channel && <span className="help"><Tlt id="team.detail.comms.keepCredentials" /></span>}
            </div>
            {limits && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {ACCESS_FIELDS.map((key) => (
                        <div className="f" key={key}>
                            <label className="lbl" htmlFor={`ac-${key}`}><Tlt id={`team.detail.comms.field.${key}`} /></label>
                            <TagInput
                                className="in"
                                id={`ac-${key}`}
                                values={listValues(values[key])}
                                onChange={(items) => set(key, items.join("\n"))}
                                placeholder={key === "allowedUsers" ? "123456789" : "-1001234567890"}
                                describedBy={`ac-${key}-help`}
                            />
                            <span className="help" id={`ac-${key}-help`} style={wrong === key ? { color: "var(--danger)" } : undefined}>
                                <Tlt id={wrong === key ? `team.detail.comms.invalid.${key}` : `team.detail.comms.help.${key}`} />
                            </span>
                        </div>
                    ))}
                </div>
            )}
            <div className="f">
                <span className="lbl" id="ac-projects"><Tlt id="team.detail.comms.projectsLabel" /></span>
                <div role="radiogroup" aria-labelledby="ac-projects" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {[AgentChannelScope.ALL_PROJECTS, AgentChannelScope.PROJECTS].map((item) => (
                        <button key={item} className={`chip ${scope === item ? "on" : ""}`} type="button" role="radio" aria-checked={scope === item} onClick={() => setScope(item)}>
                            <Tlt id={`team.detail.comms.scope.${item}`} data={{ name: agent.name }} />
                        </button>
                    ))}
                </div>
                {scope === AgentChannelScope.PROJECTS && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {projects.map((project) => (
                            <button key={project.id} className={`chip ${projectIds.includes(project.id) ? "on" : ""}`} type="button" aria-pressed={projectIds.includes(project.id)} onClick={() => toggleProject(project.id)}>
                                {project.name}
                            </button>
                        ))}
                        {!projects.length && <span className="help"><Tlt id="team.detail.comms.noAgentProjects" data={{ name: agent.name }} /></span>}
                    </div>
                )}
                <span className="help"><Tlt id="team.detail.comms.projectsHelp" /></span>
            </div>
            </Fields>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button className="btn ghost" type="button" onClick={onClose}><Tlt id="team.cancel" /></button>
                <button className="btn primary" type="button" onClick={save} disabled={!ready || saving} aria-busy={saving}><Tlt id="team.save" /></button>
            </div>
        </ProjectsDialog>
    );
}
