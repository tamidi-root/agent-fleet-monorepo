import { HireForm } from "../components/team-hire-form";

import "./create-agent.css";

export default function CreateAgentPage() {
    return (
        <div className="pg-create-agent af-page">
            <HireForm mode="agent" />
        </div>
    );
}
