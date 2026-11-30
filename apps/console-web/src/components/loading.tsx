import { getText, Tlt } from "@clairejs/react";
import { Loader } from "ui";

//-- The shared loading animation (ui Loader) with its translated label; `page`: centred in the page or panel.
export function Loading({ page, size }: { page?: boolean; size?: "sm" | "md" }) {
    const loader = <Loader label={getText(<Tlt id="shell.loading" />)} size={size} />;
    return page ? <div className="af-loading">{loader}</div> : loader;
}
