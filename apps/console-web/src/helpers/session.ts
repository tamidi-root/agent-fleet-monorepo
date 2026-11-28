import { getAPI } from "@clairejs/client";

import { SessionApi } from "common";

import { disableGoogleAutoSelect } from "./google";
import { setSelectedTenant } from "./preferences";

export const signOut = async () => {
    await getAPI(SessionApi).logout();
    setSelectedTenant();
    disableGoogleAutoSelect();
};
