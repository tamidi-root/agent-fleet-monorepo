import { getText, Tlt } from "@clairejs/react";
import { Loader } from "ui";

//-- The shared loading animation (ui Loader) with its translated label; `page`: centred in the page or panel; `bare`:
//-- without the label, beside a text of its own
export function Loading({ page, size, bare }: { page?: boolean; size?: "sm" | "md"; bare?: boolean }) {
    const loader = <Loader label={getText(<Tlt id="shell.loading" />)} size={size} bare={bare} />;
    return page ? <div className="af-loading">{loader}</div> : loader;
}
