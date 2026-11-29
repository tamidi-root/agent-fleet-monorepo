# Monorepo

Agent Fleet apps and shared code, managed with Yarn workspaces (same layout as `myshop-v2/monorepo`).
Infrastructure lives in the sibling `cdk` repo; this repo only builds code and the release pipelines upload it.

## Requirements

- **Node.js** >= 22
- **Yarn** 1.22.19
- **Python** >= 3.12 and Docker (only for `apps/agent-runtime`)

## Installation

```bash
yarn install
```

## Project Structure

```
monorepo/
├── apps/
│   ├── backend/           # Platform Lambda: HTTP API (+ /hooks), WebSocket, scheduled jobs
│   ├── console-web/       # Home + company console, <domain> (Vite + React 19)
│   ├── admin-web/         # Platform admin, admin.<domain> (Vite + React 19)
│   ├── fleet-host/        # CLI + service on tenant machines (Linux, macOS, Windows): computers, agent laptops
│   └── agent-runtime/     # Python agent loop + base laptop image (fleet-agent)
├── e2e/                   # Playwright: console + admin flows against a local stack
├── shared/
│   ├── common/            # Roles enum, event schema, shared types and constants
│   └── ui/                # Design-system tokens (Agent Fleet "Construct" theme)
└── .github/workflows/     # CI, staging deploys, release-please + production deploys
```

## Scripts (from project root)

| Script | Description |
|---|---|
| `yarn backend` | Build and run the backend locally on :4000 (needs local MongoDB, see apps/backend/README.md) |
| `yarn migration` | Run pending migrations; after a model change, write the new migration script |
| `yarn console` / `yarn admin` | Run a web app (dev server) |
| `yarn fleet-host <command>` | Run the fleet-host CLI from source |
| `yarn build-backend` | Build the API Lambda bundle |
| `yarn build-<app>-staging` / `-production` | Build a web app for an environment |
| `yarn build-fleet-host` | Bundle the CLI to `apps/fleet-host/dist/fleet-host.cjs` (single binaries: `apps/fleet-host/scripts/build.mjs --targets …`) |
| `yarn build-agent-image` | Build the `fleet-agent:local` Docker image |
| `yarn test` | Unit tests (common, backend, fleet-host) |
| `yarn e2e` | Playwright end-to-end tests on their own ports and a fresh `agent-fleet-e2e` database |
| `yarn typecheck` | Typecheck every workspace |

## Environments

| | Staging | Production |
|---|---|---|
| Console (home + app) | https://staging.agents.tamidi.com | https://agents.tamidi.com |
| Platform admin | https://admin.staging.agents.tamidi.com | https://admin.agents.tamidi.com |
| fleet-host installer | https://get.staging.agents.tamidi.com | https://get.agents.tamidi.com |
| API (+ `/hooks/*` webhooks) | https://api.staging.agents.tamidi.com | https://api.agents.tamidi.com |
| WebSocket | wss://wss.staging.agents.tamidi.com | wss://wss.agents.tamidi.com |

Infrastructure: [agent-fleet-cdk](https://github.com/tamidi-root/agent-fleet-cdk).

## CI/CD (GitHub Actions)

- `ci.yml`: every PR and push to `main` — install, typecheck, test, build.
- `staging.yml`: every push to `main` deploys the services it touched (backend, console-web, admin-web) to staging.
- `release-please.yml`: keeps a release PR open with version bumps and changelogs from conventional commits.
  Merging it tags the released packages and deploys them to production.
- `deploy-backend.yml` / `deploy-web.yml`: reusable deploy jobs, also runnable by hand (Actions → Run workflow).

Deploys assume an AWS role through GitHub OIDC (no AWS keys stored in GitHub). Each GitHub environment
(`staging`, `production`) holds `AWS_DEPLOY_ROLE_ARN` as a variable; the role is created by the cdk repo.
Backend secrets (e.g. `DB_CONNECTION`) are GitHub Actions secrets on those environments, injected into
`apps/backend/src/config/<env>.ts` at build time by `apps/backend/build-configs/inject-secrets.mjs`.

- `deploy-fleet-host.yml`: builds `fleet-host` for every OS, signs the release (secret `FLEET_HOST_SIGNING_KEY`)
  and publishes it on `get.<domain>`; staging on every change, production on its release.

Not wired yet: publishing the `fleet-agent` image.

## Google sign-in

`GOOGLE_CLIENT_ID` in `shared/common/src/constants.ts` is the Agent Fleet OAuth web client (Google Cloud
console → Google Auth Platform → Clients). Its authorized JavaScript origins are the console and admin hosts of
each environment plus `http://localhost:5173` and `:5174`; adding a host means adding it there too. The e2e tests
use a local stand-in for Google (`e2e/support/fake-google.mjs`) with the same code path.
