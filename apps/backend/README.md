# backend

One Lambda for everything, as in myshop-v2 (`<env>-tamidi-agents-api`, created by the cdk repo with
placeholder code; the deploy workflow uploads `api-dist/`):

- HTTP API on `api.<domain>`: console and platform-admin routes, provider webhooks under `/hooks/*`
- WebSocket API on `wss.<domain>`: laptops and fleet-host (relay, heartbeats, wake-ups)
- scheduled jobs: EventBridge Scheduler invokes it with `{ job }` (`sweeper`, `billing`); the backend
  creates its own schedules using the scheduler role from the cdk `JobSchedulerStack`

Databases live on the VPS; their connection strings go into the Secrets Manager secret (`SECRET_ARN`)
or GitHub Actions secrets (`build-configs/inject-secrets.mjs`).

`yarn backend` (from the repo root) runs the HTTP routes locally on :4000.
