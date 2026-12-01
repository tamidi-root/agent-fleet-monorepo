import { getAPI } from "@clairejs/client";
import { Tlt } from "@clairejs/react";
import { useEffect, useState } from "react";

import { CompanySettingsApi, type SettingsComputer } from "common";

import { Loading } from "../components/loading";
import { ComputersSection } from "../components/settings-computers";

import "./settings.css";

//-- The company's computers (its own root menu entry): where agents run. Not a setup step: agents are hired without
//-- one and wait for one.
export default function ComputersPage() {
    const [computers, setComputers] = useState<SettingsComputer[]>();

    useEffect(() => {
        void (async () => {
            const settings = await getAPI(CompanySettingsApi).getSettings();
            if (settings) setComputers(settings.computers.computers);
        })();
    }, []);

    return (
        <div className="pg-settings pg-computers af-page" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <h1 className="mono" style={{ margin: 0, fontSize: 26, lineHeight: "32px", fontWeight: 500, letterSpacing: "-0.01em" }}><Tlt id="computers.title" /></h1>
                <p className="help" style={{ margin: 0 }}><Tlt id="computers.intro" /></p>
            </div>
            {computers ? <ComputersSection computers={computers} /> : <Loading page />}
        </div>
    );
}
