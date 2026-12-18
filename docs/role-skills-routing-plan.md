# Same skills per role, PM routes by availability (2026-12-18, built)

Replaces the hire-time skill choice in `skill-packs-plan.md` and the "weigh skills" rule in the delegation skill.

## Why

- Engineers with different skills split the work and need more coordination.
- The tenant owner must pick skills when hiring, which makes the form harder.

## Rules

1. Platform skills: each role has one skill list, set by the platform admin. Every agent of that role has all of
   them; the tenant owner never picks platform skills.
   Company skills (written by the tenant owner on Knowledge & Skills → Skills) are still given per agent by the
   tenant owner, on hire and on the agent's page.
2. A project can have several engineers. They are interchangeable.
3. The PM chooses the engineer for each part, by availability, never by skill:
   - an engineer with no open work comes first (if several have none: the one given work longest ago);
   - otherwise, the engineer with the earliest **free at** time.
   - **free at** for an engineer = the latest of: the `estimate` of each started work item, and the `deadline` of each
     queued item that has no estimate yet. A part the PM gives in the same run counts toward that engineer's load
     for the next choice.
   - The platform only gives the numbers; the PM decides. It may keep parts that change the same code with one
     engineer, even if that engineer is not free first.

## Model

| Was | Now |
|---|---|
| `RoleDefault { requiredSkillIds, suggestedPackIds }` | `RoleDefault { requiredSkillIds }` (name kept: every agent of the role has them) |
| `SkillPack` entity + admin "Skill packs" tab | removed |
| `Agent.skills` chosen at hire (required ∪ ticked) | `Agent.skills` = the role's list (kept in step by the platform) ∪ the company skills the tenant owner gave |
| `Agent.autoUpdateSkills` | kept (it only controls versions) |

- When the admin saves a role's list, every agent of that role gets new skills added (at the current version) and
  removed platform skills dropped (`syncRoleSkills`, replacing `backfillRequiredSkills`).
- New migration `1797568851553` (no old one touched): `requiredSkillIds` = itself ∪ the published skills of the role's suggested packs;
  drop `SkillPack`; every agent's platform skills reset to its role's list, keeping the version it already pinned;
  its company skills stay.

## Backend

- `pinSkills(tenantId, role, companySkillIds, current)`: the role's list ∪ the chosen company skills (only the
  company's own skills are accepted).
- Hire and update agent bodies: `skills` becomes `companySkills`; `PUT /admin/role-defaults/:role` takes `{ requiredSkillIds }`; skill pack
  endpoints are removed; the catalog response loses `packs` and `suggestedPackIds`.
- `workloads()`: adds `freeAt` (rule 3; work in review holds nobody) and `lastGivenAt`; `busyUntil` is replaced by
  `freeAt`.

## Runtime (agent-runtime `tasks.py`)

- `give_part` keeps `to`: the PM names the engineer.
- The PM's brief lists its engineers soonest free first ("Peter (free now); Khoa (free about 2026-12-20)"), with the
  rule: same skills, give each part to one free now, else to the one free soonest, same code to one engineer.
  `profile()` loses the skills line.
- The integration item (an engineer combines the parts) goes to the engineer free soonest.
- Each part noted in the run moves its engineer's free at forward by its `days`, and the `give_part` reply shows the
  new value ("Part 2 for Linh; Linh now free about Dec 20"), so the PM's next choice uses current numbers.
- Rework of a reopened item stays with its engineer (unchanged).

## Console and admin

- Hire form: no pack chips and no platform skills; a company skills picker shows only when the company has any.
- Agent page, skills card: the platform skills read-only, the company skills editable, the auto-update toggle.
- Admin → Skills → Role defaults: one skill list per role, Edit / Cancel / Save. The Skill packs tab is gone.
- i18n: remove unused keys, add the read-only card text.

## Delegation skill (draft, applied by the admin, not a migration)

Replace **Choosing who** with:

> **Choosing who**: engineers on a project all have the same skills; never choose by skill. Give each part to an
> engineer who is free now; if none is, to the one free soonest (your brief lists them by free at). Parts that change
> the same code go to one engineer. Set deadlines from that engineer's load and record. If nobody can finish in time,
> plan anyway and tell the giver, with a proposal.

The secretary keeps choosing the PM by project.

## Order

1. Backend: model, migration, `pinSkills`, role-default save with add/remove backfill, `workloads().freeAt`.
2. Runtime: free at in the profile and brief, updated per noted part.
3. Console: hire form, read-only skills card. Admin: single list per role, packs tab removed.
4. e2e: hire with no skill step → agent has the role list; two engineers on a project, one busy → the brief shows
   one free now and the other's free at; `workloads()` unit tests for free at.
