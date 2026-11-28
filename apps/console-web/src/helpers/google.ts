import { config } from "../config";

type GoogleWindow = Window & { google?: Google };

const waitForGoogle = async (timeoutMs = 10000) => {
    const started = Date.now();
    while (!(window as GoogleWindow).google?.accounts?.id) {
        if (Date.now() - started > timeoutMs) {
            throw new Error("Google sign-in did not load");
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return (window as GoogleWindow).google!;
};

//-- Google Identity Services draws its own button; it is laid over the design's "Continue with Google"
//-- button (transparent), so clicks open Google's popup and return an ID token.
export async function mountGoogleButton(container: HTMLElement, onCredential: (credential: string) => void) {
    const google = await waitForGoogle();

    google.accounts.id.initialize({
        client_id: config.GOOGLE_CLIENT_ID,
        callback: (response) => onCredential(response.credential),
        ux_mode: "popup",
        auto_select: false,
        cancel_on_tap_outside: true,
    });

    container.replaceChildren();
    google.accounts.id.renderButton(container, {
        type: "standard",
        theme: "filled_black",
        size: "large",
        text: "continue_with",
        width: Math.min(400, Math.max(200, Math.round(container.getBoundingClientRect().width))),
    });
}

export const disableGoogleAutoSelect = () => (window as GoogleWindow).google?.accounts?.id?.disableAutoSelect();
