//-- A tiny toast bus: the error handler and pages publish, <Toaster /> shows the latest message.
export interface Toast {
    message: string;
    kind?: "error" | "ok";
}

const EVENT = "af:toast";

export const notify = (toast: Toast) => window.dispatchEvent(new CustomEvent<Toast>(EVENT, { detail: toast }));

export const onToast = (listener: (toast: Toast) => void) => {
    const handler = (event: Event) => listener((event as CustomEvent<Toast>).detail);
    window.addEventListener(EVENT, handler);
    return () => window.removeEventListener(EVENT, handler);
};
