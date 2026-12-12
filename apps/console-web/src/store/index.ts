import { useDispatch as useClaireDispatch, useStore as useClaireStore } from "@clairejs/react";

import type { ProjectSummary, TenantOverview, UserCompany, UserInfo } from "common";

export class DataStore {
    me?: {
        user: UserInfo;
        companies: UserCompany[];
    };
    //-- the selected company
    company?: TenantOverview;
    //-- Focus Mode's side panel: the active projects that have a PM, most recently active first
    focusProjects?: ProjectSummary[];
}

export const useStore = <T,>(selector?: (store: DataStore) => T) => useClaireStore(DataStore, selector);

export const useDispatch = <T,>(selector?: (store: DataStore) => T) => useClaireDispatch(DataStore, selector);
