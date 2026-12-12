import type { RouterConfig } from "@clairejs/client";

import ConsoleShell from "../components/console-shell";
import Root from "../components/root";
import ActivitiesPage from "../pages/activities";
import AddProjectPage from "../pages/add-project";
import AgentDetailPage from "../pages/agent-setup";
import AgentsPage from "../pages/agents";
import BillDetailPage from "../pages/bill-detail";
import BillingPage from "../pages/billing";
import CompanyPage from "../pages/company";
import CreateAgentPage from "../pages/create-agent";
import HireSecretaryPage from "../pages/hire-secretary";
import KnowledgePage from "../pages/knowledge";
import KeySetupPage from "../pages/key-setup";
import HomePage from "../pages/main";
import { PrivacyPage, TermsPage } from "../pages/legal";
import LoginPage from "../pages/login";
import ProjectDetailPage from "../pages/project-detail";
import ProjectsPage from "../pages/projects";
import SettingsPage from "../pages/settings";
import ComputersPage from "../pages/computers";
import ConnectorCallbackPage from "../pages/connector-callback";
import ConnectorDetailPage from "../pages/connector-detail";
import ConnectorsPage from "../pages/connectors";
import FocusPage, { FocusAttentionPage, FocusChatPage } from "../pages/focus";
import WelcomePage from "../pages/tenant-onboarding";

const routes: RouterConfig = {
    path: "",
    component: { view: Root },
    children: [
        { path: "", component: { view: HomePage } },
        { path: "login", component: { view: LoginPage } },
        { path: "welcome", component: { view: WelcomePage } },
        { path: "welcome/key", component: { view: KeySetupPage } },
        { path: "terms", component: { view: TermsPage } },
        { path: "privacy", component: { view: PrivacyPage } },
        {
            path: "",
            component: { view: ConsoleShell },
            children: [
                { path: "company", component: { view: CompanyPage } },
                { path: "company/settings", component: { view: SettingsPage } },
                { path: "computers", component: { view: ComputersPage } },
                { path: "connectors", component: { view: ConnectorsPage } },
                { path: "connectors/callback", component: { view: ConnectorCallbackPage } },
                { path: "connectors/:id", component: { view: ConnectorDetailPage } },
                { path: "projects", component: { view: ProjectsPage } },
                { path: "projects/new", component: { view: AddProjectPage } },
                { path: "projects/:id", component: { view: ProjectDetailPage } },
                { path: "knowledge", component: { view: KnowledgePage } },
                { path: "team", component: { view: AgentsPage } },
                { path: "team/hire-secretary", component: { view: HireSecretaryPage } },
                { path: "team/hire", component: { view: CreateAgentPage } },
                { path: "team/:id", component: { view: AgentDetailPage } },
                { path: "activities", component: { view: ActivitiesPage } },
                { path: "billing", component: { view: BillingPage } },
                { path: "billing/:id", component: { view: BillDetailPage } },
                { path: "focus", component: { view: FocusPage } },
                { path: "focus/:id", component: { view: FocusChatPage } },
                { path: "focus/:id/attention", component: { view: FocusAttentionPage } },
            ],
        },
    ],
};

export default routes;
