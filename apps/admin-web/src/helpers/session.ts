import { getAPI } from "@clairejs/client";

import { AdminSessionApi } from "common";

import { disableGoogleAutoSelect } from "./google";

export const signOut = async () => {
    await getAPI(AdminSessionApi).logout();
    disableGoogleAutoSelect();
};
