import { useLanguage } from "@clairejs/react";
import { Outlet } from "@clairejs/react-web";
import { Suspense, useEffect, useState } from "react";

import { onToast, type Toast } from "../helpers/notify";
import { getLanguage, saveLanguage } from "../helpers/preferences";

//-- Root route: sets the language once, shows toasts, renders the page.
export default function Root() {
    const [language, setLanguage] = useLanguage();
    const [toast, setToast] = useState<Toast>();

    useEffect(() => {
        const saved = getLanguage();
        saveLanguage(saved);
        setLanguage(saved);
    }, []);

    useEffect(
        () =>
            onToast((next) => {
                setToast(next);
                window.setTimeout(() => setToast((current) => (current === next ? undefined : current)), 5000);
            }),
        [],
    );

    if (!language) {
        return null;
    }

    return (
        <>
            <Suspense>
                <Outlet />
            </Suspense>
            {toast && (
                <div className={`af-toast ${toast.kind === "ok" ? "ok" : ""}`} role="status">
                    {toast.message}
                </div>
            )}
        </>
    );
}
