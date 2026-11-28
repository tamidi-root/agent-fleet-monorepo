//-- TODO: replace with the Agent Fleet OAuth web client (Google Cloud console → APIs & Services → Credentials).
//-- Authorized JavaScript origins: https://staging.agents.tamidi.com, https://admin.staging.agents.tamidi.com,
//-- https://agents.tamidi.com, https://admin.agents.tamidi.com, http://localhost:5173, http://localhost:5174.
//-- Not a secret: the console, the admin app and the backend (token audience) all read it from here.
export const GOOGLE_CLIENT_ID = "agent-fleet-google-client-id.apps.googleusercontent.com";

export const LANGUAGES = ["en", "vi"] as const;
export type Language = (typeof LANGUAGES)[number];
