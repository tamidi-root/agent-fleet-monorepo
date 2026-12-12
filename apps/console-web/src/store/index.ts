import { useDispatch as useClaireDispatch, useStore as useClaireStore } from "@clairejs/react";

import type { ProjectSummary, TeamChatUnread, TenantOverview, UserCompany, UserInfo } from "common";

export class DataStore {
    me?: {
        user: UserInfo;
        companies: UserCompany[];
    };
    //-- the selected company
    company?: TenantOverview;
    //-- Focus Mode's side panel: the active projects that have a PM, most recently active first
    focusProjects?: ProjectSummary[];
    //-- the team chats with messages the signed-in person hasn't read (Focus Mode's side panel counts)
    teamUnread?: TeamChatUnread[];
}

export const useStore = <T,>(selector?: (store: DataStore) => T) => useClaireStore(DataStore, selector);

export const useDispatch = <T,>(selector?: (store: DataStore) => T) => useClaireDispatch(DataStore, selector);
