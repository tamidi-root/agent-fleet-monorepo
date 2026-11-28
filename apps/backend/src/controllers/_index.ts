import { Register } from "@clairejs/core";
import { DefaultHttpRequestHandler } from "@clairejs/server";

import "./security/authorizer-provider";

import "./system-controller";
import "./session-controller";
import "./user-controller";
import "./tenant-controller";

//-- console, company-scoped
import "./agent-controller";
import "./project-controller";
import "./company-settings-controller";
import "./activity-controller";

//-- platform admin
import "./admin/admin-session-controller";
import "./admin/admin-controller";

@Register()
export class HttpRequestHandler extends DefaultHttpRequestHandler {}
