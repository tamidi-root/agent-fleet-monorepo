import { HireForm } from "../components/team-hire-form";

import "./hire-secretary.css";

export default function HireSecretaryPage() {
    return (
        <div className="pg-hire-secretary af-page">
            <HireForm mode="secretary" />
        </div>
    );
}
