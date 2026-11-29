# AGENTS.md

Guidance for coding agents working in this repository.

## Design

- Architecture notes: `docs/ai-agent-fleet-design.md`; computers and fleet-host: `docs/computer-registration.md`.
  UI screens: the Agent Fleet design canvas.
- Roles are a fixed enum (`shared/common/src/roles.ts`): SECRETARY, PROJECT_MANAGER, ENGINEER.
- Agents, computers, memory and model keys are tenant property. Platform code must not read tenant PII
  or control tenant agents/computers.

## Commits

- Commit messages must follow the release-please convention:
  `feat(scope): what is the change`, `fix(scope): what is the change`, or
  `chore(scope): what is the change`.

## Backend

- Resources (Lambdas, table, queues, buckets) are created by the `cdk` repo; code here only reads their
  names from the environment. Add a resource there first.
- Backend secrets live in GitHub Actions secrets and are injected into `src/config/<env>.ts` at build.
  When adding one, add it to `Config`, to SECRET_NAMES in `apps/backend/build-configs/inject-secrets.mjs`,
  and map it in `.github/workflows/deploy-backend.yml`. Never commit secret values.

## Frontend

- UI implementation must always include i18n translations for user-facing text.
- Implement the UI in a clean and clear way, no excessive helpers, subtitles.

## TypeScript

- Read the relevant framework API before implementing against it.
- Avoid `as any` and other casts to `any`; use proper types, generics, type guards or local interfaces.

## Ambiguity

- If anything is unclear enough to affect execution, ask the user before proceeding.
