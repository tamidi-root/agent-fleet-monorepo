import { useDispatch as useClaireDispatch, useStore as useClaireStore } from "@clairejs/react";

import type { TenantOverview, UserCompany, UserInfo } from "common";

export class DataStore {
    me?: {
        user: UserInfo;
        companies: UserCompany[];
    };
    //-- the selected company
    company?: TenantOverview;
}

export const useStore = <T,>(selector?: (store: DataStore) => T) => useClaireStore(DataStore, selector);

export const useDispatch = <T,>(selector?: (store: DataStore) => T) => useClaireDispatch(DataStore, selector);
