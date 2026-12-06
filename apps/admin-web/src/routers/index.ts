import type { RouterConfig } from "@clairejs/client";

import AdminShell from "../components/admin-shell";
import Root from "../components/root";
import AdminBillPage from "../pages/admin-bill";
import AdminBillsPage from "../pages/admin-bills";
import AdminPaymentsPage from "../pages/admin-payments";
import AdminSettingsPage from "../pages/admin-settings";
import AdminSkillPage from "../pages/admin-skill";
import AdminSkillVersionPage from "../pages/admin-skill-version";
import AdminSkillsPage from "../pages/admin-skills";
import AdminTenantPage from "../pages/admin-tenant";
import AdminTenantsPage from "../pages/admin-tenants";
import LoginPage from "../pages/login";
import OverviewPage from "../pages/system-admin";

const routes: RouterConfig = {
    path: "",
    component: { view: Root },
    children: [
        { path: "login", component: { view: LoginPage } },
        {
            path: "",
            component: { view: AdminShell },
            children: [
                { path: "", component: { view: OverviewPage } },
                { path: "tenants", component: { view: AdminTenantsPage } },
                { path: "tenants/:id", component: { view: AdminTenantPage } },
                //-- /billing?tenant=<id> shows one company's bills
                { path: "billing", component: { view: AdminBillsPage } },
                { path: "billing/:id", component: { view: AdminBillPage } },
                //-- /payments?status=PENDING shows one status
                { path: "payments", component: { view: AdminPaymentsPage } },
                //-- /skills?tab=defaults opens the role defaults tab
                { path: "skills", component: { view: AdminSkillsPage } },
                { path: "skills/:id", component: { view: AdminSkillPage } },
                { path: "skills/:id/versions/:version", component: { view: AdminSkillVersionPage } },
                { path: "settings", component: { view: AdminSettingsPage } },
            ],
        },
    ],
};

export default routes;
