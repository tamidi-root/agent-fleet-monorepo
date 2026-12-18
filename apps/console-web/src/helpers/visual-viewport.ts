import { useEffect } from "react";

//-- an on-screen keyboard shorter than this is not told apart from the browser's bars moving
const KEYBOARD_MIN = 120;

//-- iOS Safari opens its keyboard over the layout viewport: 100vh/100dvh stay as they were and the page scrolls to the
//-- focused field. While this is mounted, html.vv-lock (focus.css) pins the shell to the visual viewport through
//-- --vv-top/--vv-h, and html[data-kb] is set while the keyboard is up.
export const useVisualViewportLock = () => {
    useEffect(() => {
        const viewport = window.visualViewport;
        const root = document.documentElement;
        root.classList.add("vv-lock");
        const update = () => {
            if (!viewport) return;
            root.style.setProperty("--vv-top", `${viewport.offsetTop}px`);
            root.style.setProperty("--vv-h", `${viewport.height}px`);
            const covered = window.innerHeight - viewport.height * viewport.scale;
            root.toggleAttribute("data-kb", viewport.scale <= 1.01 && covered > KEYBOARD_MIN);
        };
        update();
        viewport?.addEventListener("resize", update);
        viewport?.addEventListener("scroll", update);
        return () => {
            viewport?.removeEventListener("resize", update);
            viewport?.removeEventListener("scroll", update);
            root.classList.remove("vv-lock");
            root.removeAttribute("data-kb");
            root.style.removeProperty("--vv-top");
            root.style.removeProperty("--vv-h");
        };
    }, []);
};
