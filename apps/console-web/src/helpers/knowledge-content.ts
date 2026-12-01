import { type AgentKeyInfo, type KnowledgeEntry, knowledgeContext, type KnowledgeListResponse, openJson, readKnowledge, tenantReader } from "common";

import { writersOf } from "./agent-memory";
import { unlockedKeys, unlockedTenantId } from "./keys";

//-- Knowledge as the console shows it: opened here with the company key, checked against its writer (the owner's
//-- company key, or an agent's key it endorsed: agents write knowledge too). An item that doesn't open is shown as such.

export interface KnowledgeView extends Omit<KnowledgeEntry, "content"> {
    name: string;
    detail?: string;
    unreadable?: boolean;
}

export interface KnowledgeViews {
    company: KnowledgeView[];
    projects: KnowledgeView[];
}

const openAll = async (entries: KnowledgeEntry[], keys: AgentKeyInfo[]): Promise<KnowledgeView[]> => {
    const tenantKeys = unlockedKeys();
    const tenantId = unlockedTenantId();
    const writers = await writersOf(tenantKeys, keys);
    return await Promise.all(
        entries.map(async ({ content, ...rest }) => {
            try {
                const value = await openJson(content, { context: knowledgeContext(tenantId, rest.projectId, rest.kind), reader: tenantReader(tenantKeys), verify: (id) => writers.get(id) });
                return { ...rest, ...readKnowledge(value) };
            } catch {
                return { ...rest, name: "", unreadable: true };
            }
        }),
    );
};

export const readKnowledgeList = async (list: KnowledgeListResponse): Promise<KnowledgeViews> => {
    const [company, projects] = await Promise.all([openAll(list.company, list.keys), openAll(list.projects, list.keys)]);
    return { company, projects };
};

