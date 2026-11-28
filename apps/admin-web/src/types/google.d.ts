interface GoogleCredentialResponse {
    credential: string;
    select_by?: string;
    clientId?: string;
}

interface GoogleIdConfiguration {
    client_id: string;
    callback: (response: GoogleCredentialResponse) => void;
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
    context?: string;
    itp_support?: boolean;
    ux_mode?: "popup" | "redirect";
}

interface GoogleButtonConfiguration {
    type?: "standard" | "icon";
    theme?: "outline" | "filled_blue" | "filled_black";
    size?: "large" | "medium" | "small";
    text?: "signin_with" | "signup_with" | "continue_with" | "signin";
    shape?: "rectangular" | "pill" | "circle" | "square";
    logo_alignment?: "left" | "center";
    width?: string | number;
}

interface Google {
    accounts: {
        id: {
            initialize: (config: GoogleIdConfiguration) => void;
            prompt: (callback?: (notification: { isNotDisplayed: () => boolean; isSkippedMoment: () => boolean }) => void) => void;
            renderButton: (element: HTMLElement, config: GoogleButtonConfiguration) => void;
            revoke: (hint: string, callback?: () => void) => void;
            disableAutoSelect: () => void;
        };
    };
}

declare const google: Google;
