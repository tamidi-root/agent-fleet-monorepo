import { useDispatch as useClaireDispatch, useStore as useClaireStore } from "@clairejs/react";

export class DataStore {
    //-- the signed-in platform admin
    admin?: { email: string };
}

export const useStore = <T,>(selector?: (store: DataStore) => T) => useClaireStore(DataStore, selector);

export const useDispatch = <T,>(selector?: (store: DataStore) => T) => useClaireDispatch(DataStore, selector);
