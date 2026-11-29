# backend

ClaireJS backend (same conventions as myshop-v2: DI providers in `src/app.ts`, controllers in
`src/controllers`, services in `src/services`, models/DTOs/API clients in `shared/common`).

One Lambda for everything (`<env>-tamidi-agents-api`, created by the cdk repo with placeholder code; the
deploy workflow uploads `api-dist/`):

- HTTP API on `api.<domain>`: console and platform-admin routes, provider webhooks under `/hooks/*`
- WebSocket API on `wss.<domain>`: laptops and fleet-host (relay, heartbeats, wake-ups) — not built yet
- scheduled jobs (Claire jobs, as in myshop-v2): `@Job` handlers in `src/controllers/jobs`. On AWS, EventBridge
  Scheduler schedules invoke the Lambda; `POST /job` syncs them to `CRON_JOBS` (the deploy workflow calls it).
  Locally, a scheduler in the process coordinated through Redis (`REDIS_SERVER`, default `redis://localhost:6379`);
  run `curl -X POST localhost:4000/job` once to schedule them.

## Sign-in

Both apps use Google Identity Services: the browser gets a Google ID token, the backend verifies it against
Google's keys (issuer, audience = `GOOGLE_CLIENT_ID` in `shared/common/src/constants.ts`, verified email).

- Console (`POST /session`): any Google account. First sign-in creates the user; the company picker and
  onboarding (`POST /tenant`, the domain needs MX records) follow. Company-scoped calls send `x-tenant-id`,
  checked against the caller's membership (`TenantService.requireMember`).
- Platform admin (`POST /admin/session`): only the account in `SystemSetting.ADMIN_EMAIL` (seeded to
  `root@tamidi.com` by the first migration). No user or company is created. Admin tokens are signed for
  another audience, so console and admin sessions never work on each other's endpoints.

Sessions are JWTs signed with `JWT_SECRET` (GitHub Actions secret, optional). Without it, a secret generated
once is kept in the database (`SigningKeyService`).

## Database and migrations

MongoDB (replica set, transactions). Locally:

```bash
docker run -d --name agent-fleet-mongo -p 27027:27017 mongo:7 --replSet rs0
docker exec agent-fleet-mongo mongosh --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
```

`apps/backend/.env` holds `DB_CONNECTION` (and optionally `JWT_SECRET`). Migrations live in
`src/migration` (`metadata.json` + `scripts/`). Pending ones run at startup (local) and once per Lambda cold
start. After changing a model, run `yarn migration` from the root: it writes a new script for review.

## Running locally

Uploads (agent avatars) go to S3 under `assets/` (served by `static.<domain>`) through presigned PUTs; locally
run `yarn file` for the ClaireJS file server on :2001.

`yarn backend` builds the bundle with webpack (decorator metadata needs the TypeScript compiler) and serves
it on :4000. Scheduled jobs need Redis locally (`docker run -d --name redis -p 6379:6379 redis:7`); after the first
start, `curl -X POST localhost:4000/job` schedules them. `yarn test` runs the unit tests; the browser flows are in `e2e/` (`yarn e2e`).
