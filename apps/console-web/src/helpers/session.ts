import { getAPI } from "@clairejs/client";

import { SessionApi } from "common";

import { disableGoogleAutoSelect } from "./google";
import { forgetKeys } from "./keys";
import { setSelectedTenant } from "./preferences";

//-- also drops the company key kept on this device: the next sign-in here unlocks again
export const signOut = async () => {
    await forgetKeys();
    await getAPI(SessionApi).logout();
    setSelectedTenant();
    disableGoogleAutoSelect();
};
