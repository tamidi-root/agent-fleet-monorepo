# Changelog

## [0.20.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.19.0...common-v0.20.0) (2026-12-19)


### Features

* the secretary passes on the tenant owner's word; the doer closes its own task ([#152](https://github.com/tamidi-root/agent-fleet-monorepo/issues/152)) ([7a96d82](https://github.com/tamidi-root/agent-fleet-monorepo/commit/7a96d82001263bf0ffdee96625f01ef7c3274e87))


### Bug Fixes

* **agent-runtime:** tasks stop failing on reviews that can't pass, the step limit, and plans nobody approved ([#153](https://github.com/tamidi-root/agent-fleet-monorepo/issues/153)) ([67d5031](https://github.com/tamidi-root/agent-fleet-monorepo/commit/67d503155910285e50a543188db5433a9b8a7653))

## [0.19.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.18.0...common-v0.19.0) (2026-12-19)


### Features

* every agent of a role has the role's platform skills; the PM gives engineer work by availability ([#146](https://github.com/tamidi-root/agent-fleet-monorepo/issues/146)) ([23508a6](https://github.com/tamidi-root/agent-fleet-monorepo/commit/23508a6deb6fa5b8e7458b0192c0c2a5340371ee))

## [0.18.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.17.0...common-v0.18.0) (2026-12-18)


### Features

* **console-web:** a connector whose sign-in was lost shows on the side menu and in the list ([abea5e8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/abea5e8c7ce43ecb00f3b42705775376fe0a050d))

## [0.17.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.16.0...common-v0.17.0) (2026-12-15)


### Features

* **backend:** store the last tagged member of a team thread on the server; client only reads it ([88b7e91](https://github.com/tamidi-root/agent-fleet-monorepo/commit/88b7e91dae628bc0a41b620d91a8bf61ddf2341a))

## [0.16.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.15.0...common-v0.16.0) (2026-12-12)


### Features

* Focus Mode, one team chat per project ([#125](https://github.com/tamidi-root/agent-fleet-monorepo/issues/125)) ([9d428ea](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9d428ea4418d683bfa9d26a21d62e4d816287497))

## [0.15.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.14.1...common-v0.15.0) (2026-12-12)


### Features

* project secrets, and secrets in messages kept and masked ([#122](https://github.com/tamidi-root/agent-fleet-monorepo/issues/122)) ([eaef6ee](https://github.com/tamidi-root/agent-fleet-monorepo/commit/eaef6ee3bebb784080e387f3d72604fa7e0d6c37))
* the giver's word in a conversation settles the task ([#120](https://github.com/tamidi-root/agent-fleet-monorepo/issues/120)) ([6b67514](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6b675144df11d09c4610eb752b20ce712dd7d6f5))

## [0.14.1](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.14.0...common-v0.14.1) (2026-12-11)


### Bug Fixes

* **agent-runtime:** a failed task says why, its next try sees the error, and the tenant owner can try it again ([#102](https://github.com/tamidi-root/agent-fleet-monorepo/issues/102)) ([8bd95fc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8bd95fcf22b9293bbd5137a791eec1da97e1b496))

## [0.14.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.13.0...common-v0.14.0) (2026-12-10)


### Features

* **channels:** Google Chat for agents, received over Pub/Sub on the agent's computer ([#82](https://github.com/tamidi-root/agent-fleet-monorepo/issues/82)) ([13733ad](https://github.com/tamidi-root/agent-fleet-monorepo/commit/13733adc464eb0be65e5271a129c4a649d461559))
* **connectors:** read the tenant owner's Google Chat, read-only ([#83](https://github.com/tamidi-root/agent-fleet-monorepo/issues/83)) ([0c13517](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0c1351784e809a931e8bfd59d75561ce18c6a443))


### Bug Fixes

* agent runs cost less, follow-ups and answers reach their work ([#80](https://github.com/tamidi-root/agent-fleet-monorepo/issues/80)) ([90f71fb](https://github.com/tamidi-root/agent-fleet-monorepo/commit/90f71fb635a2cc492dd7169c620cbe1340f97005))
* **backend:** @clairejs/core 3.9.8, so a cold start that couldn't reach the database retries its init ([#85](https://github.com/tamidi-root/agent-fleet-monorepo/issues/85)) ([eb6190a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/eb6190ad04b495ad69b372311636456fe3bd6a7d))

## [0.13.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.12.0...common-v0.13.0) (2026-12-10)


### Features

* **billing:** stop charging for computers ([#74](https://github.com/tamidi-root/agent-fleet-monorepo/issues/74)) ([660ced4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/660ced41a96580ed647ca14f1b08ae975d1a63d7))
* **console-web:** list a LiteLLM proxy's models to pick from ([#75](https://github.com/tamidi-root/agent-fleet-monorepo/issues/75)) ([0bd34dd](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0bd34dd2560d9a8cc52ea1263661e1dbba43ae6f))
* Plane connector: the tenant owner types its MCP server's address and signs in; projects pick Plane projects ([#76](https://github.com/tamidi-root/agent-fleet-monorepo/issues/76)) ([32f4c0f](https://github.com/tamidi-root/agent-fleet-monorepo/commit/32f4c0fa9dca0d208d117d70730ce39c39c2b10a))
* Plane signs in with a personal access token or a sign-in that lands on localhost ([#77](https://github.com/tamidi-root/agent-fleet-monorepo/issues/77)) ([491053b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/491053bceea47cf48ded0fca994a6ec8b2f14976))

## [0.12.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.11.0...common-v0.12.0) (2026-12-09)


### Features

* **console:** setup links open in a new tab; the browser hand-over shows its tabs ([#69](https://github.com/tamidi-root/agent-fleet-monorepo/issues/69)) ([b37a379](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b37a3790c46e31b4abe0c73a145e1e126464613c))

## [0.11.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.10.0...common-v0.11.0) (2026-12-09)


### Features

* agents read the tenant owner's inboxes over IMAP, read-only ([#62](https://github.com/tamidi-root/agent-fleet-monorepo/issues/62)) ([aab3817](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aab3817c43c07b0a1b8e1dd38cd03021abdfc71a))
* mail discovery always looks up; busy state on every form ([#64](https://github.com/tamidi-root/agent-fleet-monorepo/issues/64)) ([f2edb7b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f2edb7b0b7477de14e26b7129dc1610db1314520))

## [0.10.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.9.0...common-v0.10.0) (2026-12-08)


### Features

* **console:** tasks move to Activities & Tasks: every project's and those on none, board or list, paginated, by project, feature and date ([#52](https://github.com/tamidi-root/agent-fleet-monorepo/issues/52)) ([bc3e038](https://github.com/tamidi-root/agent-fleet-monorepo/commit/bc3e038254e6a49a530d49bf9eabdb840c0a86f8))
* the tenant owner marks a task in review, blocked or failed as done or cancelled; cancelling cancels its open subtasks; the board leaves cancelled tasks out ([#54](https://github.com/tamidi-root/agent-fleet-monorepo/issues/54)) ([f2e984d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f2e984d5dc9b78cc4e6a5ee089be73ba89c4c986))

## [0.9.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.8.0...common-v0.9.0) (2026-12-08)


### Features

* **console:** chat message references (task, reply) and larger avatar borders ([#47](https://github.com/tamidi-root/agent-fleet-monorepo/issues/47)) ([91629ca](https://github.com/tamidi-root/agent-fleet-monorepo/commit/91629ca6b219dcfc6a94a86d221eebee49fd3c6c))

## [0.8.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.7.0...common-v0.8.0) (2026-12-08)


### Features

* **console:** unified agents table, knowledge row and task round layout; fix project memory graph ([#45](https://github.com/tamidi-root/agent-fleet-monorepo/issues/45)) ([b7705e2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b7705e291624e3a0c0bc7d95a50828abc3aa448b))

## [0.7.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.6.0...common-v0.7.0) (2026-12-08)


### Features

* agents' spend and spending-cap stops on My team; drop project budgets; environments become project knowledge ([#43](https://github.com/tamidi-root/agent-fleet-monorepo/issues/43)) ([8f3e20b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8f3e20b5c6d61927d810d24e84f2099017377f9e))
* one internal channel with files; files delivered and read on demand ([#39](https://github.com/tamidi-root/agent-fleet-monorepo/issues/39)) ([e652131](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e652131e262aacfe271facfd6b4fd44d7d5b54ee))


### Bug Fixes

* console UI fixes; PM connector tokens; git-only connections ([#41](https://github.com/tamidi-root/agent-fleet-monorepo/issues/41)) ([a397822](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a397822d383dc9bfdc7fd7f27237068718efd8f6))

## [0.6.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.5.1...common-v0.6.0) (2026-12-07)


### Features

* **console:** show connected chat channel icons on the team list ([#33](https://github.com/tamidi-root/agent-fleet-monorepo/issues/33)) ([5389181](https://github.com/tamidi-root/agent-fleet-monorepo/commit/538918183e294dcbb1473632856fe17507bb6900))

## [0.5.1](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.5.0...common-v0.5.1) (2026-12-07)


### Bug Fixes

* a project's code hosts are not reduced to one ([#32](https://github.com/tamidi-root/agent-fleet-monorepo/issues/32)) ([b59a799](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b59a799b4e0a237380fe780d671653242e4a6100))
* **connectors:** GitHub connector without an organization field ([#29](https://github.com/tamidi-root/agent-fleet-monorepo/issues/29)) ([a32851d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a32851d7c80f6d46ebd06c13f0e3603422ada36f))

## [0.5.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.4.0...common-v0.5.0) (2026-12-07)


### Features

* **connectors:** GitHub signs in with our GitHub App and a code (device flow) ([#25](https://github.com/tamidi-root/agent-fleet-monorepo/issues/25)) ([e637ba0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e637ba0ec0ba79a07043c3f859708f1b4d867bf2))


### Bug Fixes

* **connectors:** the secretary gets her access company-wide; a project's connector is picked from a real list ([#27](https://github.com/tamidi-root/agent-fleet-monorepo/issues/27)) ([445c24e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/445c24ed8c4adbddca95cf8b2ab42960b7b02ef7))
* console polish, chat panel strip, connector fixes, no git key tick ([#28](https://github.com/tamidi-root/agent-fleet-monorepo/issues/28)) ([0763628](https://github.com/tamidi-root/agent-fleet-monorepo/commit/076362807a1ea914732cbf1776158de14de4c699))

## [0.4.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.3.0...common-v0.4.0) (2026-12-07)


### Features

* **connectors:** Azure DevOps in two steps; drop the connector scope step ([#22](https://github.com/tamidi-root/agent-fleet-monorepo/issues/22)) ([25afa24](https://github.com/tamidi-root/agent-fleet-monorepo/commit/25afa243e9f66cec7521aacae8911378cd89ede8))
* **skills:** skill packs as their own records; remove the e2e suite ([#23](https://github.com/tamidi-root/agent-fleet-monorepo/issues/23)) ([f130b74](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f130b742c006825164f9b6ce548f00debbacfa79))

## [0.3.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.2.0...common-v0.3.0) (2026-12-07)


### Features

* **billing:** tax invoice info for tenants, default buyer and line items for admin ([#12](https://github.com/tamidi-root/agent-fleet-monorepo/issues/12)) ([e3000ec](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e3000ec343411d74fd130a80e00f374b862a256f))
* **channels:** tag input for Telegram allowed lists; drop docker-in-sandbox ([#10](https://github.com/tamidi-root/agent-fleet-monorepo/issues/10)) ([09d5d43](https://github.com/tamidi-root/agent-fleet-monorepo/commit/09d5d431b0f5852f5b8dbee65a4101f5e9f1b994))
* **channels:** Telegram for agents, with allowed people and groups, and config sync over the wake socket ([#9](https://github.com/tamidi-root/agent-fleet-monorepo/issues/9)) ([aa63380](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aa63380f90081004d05ae519f075328434f827c7))
* **chat:** agents wake at once, unread badge, reply chime, presence and typing ([#8](https://github.com/tamidi-root/agent-fleet-monorepo/issues/8)) ([27d1d54](https://github.com/tamidi-root/agent-fleet-monorepo/commit/27d1d54e94a4539d0e4e4db7d87e8d39ea5a0ffc))
* **connectors:** tenant owner signs in once, secretary keeps tokens; PM owns PRs, engineers git only ([#17](https://github.com/tamidi-root/agent-fleet-monorepo/issues/17)) ([08ae34f](https://github.com/tamidi-root/agent-fleet-monorepo/commit/08ae34f00390f2f3240588f158217500b00f36b0))
* **jobs:** reminders, and times read in the asker's confirmed time zone ([#11](https://github.com/tamidi-root/agent-fleet-monorepo/issues/11)) ([bae3ca0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/bae3ca046c1dc16ec3a11cc8fd6b26f888bd6c0e))
* **knowledge:** console processing states, knowledge graph and search, admin file limits ([#16](https://github.com/tamidi-root/agent-fleet-monorepo/issues/16)) ([74ce6a1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/74ce6a1d15bea5bb5bcb95efdb1dba7246346dd3))
* **knowledge:** process knowledge and files into shared memory ([#15](https://github.com/tamidi-root/agent-fleet-monorepo/issues/15)) ([41f2abc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/41f2abc8dcd050222a888af3a97b3e9e1cbffc66))
* **memory:** shared company and project memory layers ([#13](https://github.com/tamidi-root/agent-fleet-monorepo/issues/13)) ([635f796](https://github.com/tamidi-root/agent-fleet-monorepo/commit/635f7969da12105e42683be37aae56ccdc56f9e5))
* skills — packs and role skills, admin Add a skill, draft delete, agents load skills on demand; drop needs ([#19](https://github.com/tamidi-root/agent-fleet-monorepo/issues/19)) ([d35eae3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d35eae3e1e6c2970d5514f82b1bd81565c08bc32))
* **tasks:** board shows the last 14 days; paged all-tasks page with a project filter ([#14](https://github.com/tamidi-root/agent-fleet-monorepo/issues/14)) ([5e7ccb9](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5e7ccb9227513d360424159a7bd655aef532af14))

## [0.2.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.1.0...common-v0.2.0) (2026-12-06)


### Features

* **admin-web:** Payments page — every mana purchase and bill payment, accepted by hand once the transfer is in the bank ([3266af7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3266af7c6d4ad2e4ad8d1a65cb521bdc6d54b156))
* **console-web:** delete a project without tasks, confirmed by typing its name ([d338adc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d338adcb5c68e1abc49b6b549d8bc5217c2cad1e))

## [0.1.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.0.1...common-v0.1.0) (2026-12-06)


### ⚠ BREAKING CHANGES

* fleet-host register needs --tenant-key; AI provider keys and mailbox passwords are sent as sealed envelopes, no longer as plain values.
* project goals, knowledge items and channel configurations are envelopes in the API and the database; plain values are removed by the migration.
* ProjectChannelType is now ChannelProvider; a channel's type, space, target, branch, azureProject and option flags move into channelConfiguration. Existing channels are not migrated.

### Features

* **admin-web:** billing setup: payout account linked with SePay, e-invoice provider account ([986a2e2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/986a2e292fac4908a39e9e6602b6980ebf4206cd))
* **admin-web:** role skills can be available (offered, not pre-selected) ([af13d63](https://github.com/tamidi-root/agent-fleet-monorepo/commit/af13d63618d2f40add9042d17959fd5fa79b8b04))
* **admin-web:** system settings as Limits, Pricing and Billing tabs; quote currency and ratio ([aea4043](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aea40430a8e6a83974ed4fcc492f4126f626539e))
* **admin:** Billing page with bills across tenants, bill breakdown and a payment log ([75766be](https://github.com/tamidi-root/agent-fleet-monorepo/commit/75766be1cbe0886f9b13edb4912f36f909d77b97))
* **admin:** restriction and bills on the tenant page, mark a bill paid by hand ([d516895](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d516895411f4a5a52af159f533f047fe3f502031))
* agent keys made in the owner's browser; no pairing code ([d02c0ec](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d02c0ec810ace81127eb6791c86807806ab13253))
* agent keys, key sync and secret cards ([0a1fc66](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0a1fc660770d9935263e109b9251a1bc813df6cb))
* agent loop on the platform: tasks, relay and per-agent inboxes ([c7297c4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c7297c47a5a6cd1f93d8a18b4bade22b95032d4f))
* agent memory handed over to a new computer's key, and View memory as a graph ([37c51ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/37c51ce761bdafbb901f756bc4a22f9f1af74432))
* **agent-chat:** each agent is its own Slack and Lark app, pushed to the agent's computer ([85e90f0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/85e90f0f39f88e0f29f640ba01d07e62c4dd6b29))
* **agent-runtime:** agents know who writes on Slack and take their photo and profile from the platform ([00e3e1b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/00e3e1b49837f1bfae50d11901478bce41450b5b))
* **agent-runtime:** agents post to Slack as themselves and sign in to Lark ([ff5a142](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ff5a142b3ece8986d09d9119ca457c50a74a7bf0))
* **agent-runtime:** AI providers are used in the company's order; one out of credit hands the call to the next, and platform tokens tag each call with its part ([6d014e3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6d014e35ab8fc9873017cf71d8f6f3108af9b4f9))
* **agent-runtime:** ask the owner for captcha help, with a Need attention item ([cfeb197](https://github.com/tamidi-root/agent-fleet-monorepo/commit/cfeb19756deea264a6e0ab18e3077997c032d3b5))
* **agent-runtime:** every agent has a terminal, a browser and its mailbox, and writes to the owner in its own words ([1f9a9ba](https://github.com/tamidi-root/agent-fleet-monorepo/commit/1f9a9bae62eb523e63c6df694190ff95d29181d3))
* **agent-runtime:** Lark, Jira and Notion connectors; a shared credential reaches the server an agent runs ([d70d95b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d70d95bb906f31963b2f20c0cb122d99fce960f9))
* **agent-runtime:** memory ontology with a profile per role ([55fffa0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/55fffa0603c35eae10a812140f2149070fe9efae))
* **agent-runtime:** the agent's terminal runs as its own user, with owner-approved installs ([a47ee27](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a47ee27689d13a97ee4ffc8cdf8533b2c0e2bb63))
* **agent-runtime:** the owner's messages reach a running task, and a reply waits for the owner to finish writing ([2af05a0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2af05a0aa54d308604365053e9067e36befc1959))
* agents connect to MCP servers themselves; publish the runtime image ([87bd6e8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/87bd6e883874b7d5c8ae13153732497f75fb39d8))
* agents have no email: no mailbox, no company email domain, no email channel ([b84b464](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b84b4641935b43e768e99a798a2914533ba6bf88))
* agents' pictures and skill counts on project screens ([589b360](https://github.com/tamidi-root/agent-fleet-monorepo/commit/589b360c2663956feda494e4d1e77c2a970d4723))
* **agents:** the owner takes over an agent's browser to pass a captcha ([06a9a52](https://github.com/tamidi-root/agent-fleet-monorepo/commit/06a9a52fe705755855d8a2ffff71348300bf81e5))
* **backend:** a task records who gave it and the email thread it came from, the giver reviews it, and agents read a thread's newer messages ([1f5544a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/1f5544a13d9accf8225390eedfd3a954bc09ad00))
* **backend:** agent jobs are stored on the platform and run on the agent's computer; platform crons run every 10 minutes at most ([5745057](https://github.com/tamidi-root/agent-fleet-monorepo/commit/574505701f8ffa549225af0116f5e3bacf882e8c))
* **backend:** ClaireJS backend with Google sign-in, companies, team, projects and platform admin ([ddd30c9](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ddd30c97c0f3fef362a7152ab3885b36da80a7ff))
* **backend:** live events for the console over the WebSocket API ([295374e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/295374eba11d2e570cda68fd82092f980a2ecb32))
* **backend:** monthly bills paid by bank transfer, restriction 7 days after an unpaid bill, Platform tokens usage per agent and part, admin markup and catalog, VAT e-invoices ([ce14231](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ce1423171569a28014e646916e8d1dc26b0466d1))
* **backend:** one company per person, data-driven role skills, avatar uploads and faster requests ([af17d6c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/af17d6c49f42b9a1cd6a3cfa19796bfa309f928e))
* **backend:** owner identity tool and trust skills for agents ([9373aea](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9373aea664743930deb6b086d72a78e70ad48406))
* **backend:** platform MCP tools for agents ([aa4b332](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aa4b33267be23a8be52e974484627267bffbe047))
* **backend:** platform tokens: companies and agents on the platform LiteLLM, provider order of use, and mana bought by bank transfer ([829e299](https://github.com/tamidi-root/agent-fleet-monorepo/commit/829e299a39a72108c96c85c9a1daa032cf7d5d7f))
* **billing:** a refresh button on the Mana left card reads the company's spend now and saves the balance ([3044335](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3044335cc6fecdff69c5238dda290be980f66b6b))
* **billing:** own-key spend by part on the bill, reported by the agents ([52f2302](https://github.com/tamidi-root/agent-fleet-monorepo/commit/52f23023dd207de3b7975c610f52ff67e26e900b))
* **browser:** the owner picks the hand-over's picture quality and can hear the page ([8bab8f2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8bab8f2e5f58cc877d6b189cd8a9e1005d8061d7))
* **common:** use the Agent Fleet Google OAuth client for sign-in ([539ab5d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/539ab5d5f1d6fbb7f9b1d1cc4e5ae9466af84aa0))
* company encryption key and encrypted project content ([94c7743](https://github.com/tamidi-root/agent-fleet-monorepo/commit/94c774395e01e9b9fae6298dfb77859c34fa2186))
* company knowledge, and the secretary reads every project ([237d3ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/237d3ceaf1db4b44eb73c2413a1cf311c948db10))
* company-owned skills ([df9c75f](https://github.com/tamidi-root/agent-fleet-monorepo/commit/df9c75f2eaa4cd0cc34a450b31705b537da2365f))
* confirm agent keys with a pairing code from the computer ([0a9b227](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0a9b2272f781c0912940da8a31e5f8f01d1d31f6))
* connectors, computers page and OpenHands inner loop ([86e4b90](https://github.com/tamidi-root/agent-fleet-monorepo/commit/86e4b90ef459f6004b1e86304b246ea09a1f4b60))
* **connectors:** Slack app template, Slack's MCP server, no secretary rollout ([6339668](https://github.com/tamidi-root/agent-fleet-monorepo/commit/633966809832be05d410fec7166d2d71d7805995))
* **connectors:** Slack messages reach agents over the company app's Socket Mode ([2e8fdbc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2e8fdbc1405062c008e3578acbf880c0fe42adbf))
* console chat with agents, and a first agent runtime ([b839fef](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b839fef71039956201a0c9f6d590789768a136a8))
* **console-web:** AI providers in order of use with drag and drop, Platform tokens with mana left, Buy mana by bank transfer, and mana on the company page ([348b24e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/348b24e49c5575135e56b07f392285d957e9bff1))
* **console-web:** computer picker and confirmations in modals; one computer per agent, no moving ([3fe0931](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3fe09310d2db86d714ce871be7499f66a14a4004))
* **console-web:** connector fields with examples, hints and checks ([8cf32c3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8cf32c315c01d70fc5b314be820e0524747f676a))
* **console-web:** dismiss a finished memory move's notice, kept on the server; drop the access line from the Memory tab ([f74d60e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f74d60e3c1f251f6f1fb2aa4701ad249369f513f))
* **console-web:** show the agent's runtime version and build in the computer card ([2dc4d27](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2dc4d271efede82f6f40080b7ce6e0a1de0b7ed4))
* **console-web:** the agent chat loads 20 messages at a time, older ones as it is scrolled up ([b6eaa2a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b6eaa2adc1545c5ebf04ea5da6095e5297413498))
* **console:** a task board on the project page ([511437d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/511437d9611d3c0522eacf4043b597d548acdaf5))
* **console:** stronger encryption promise on the key setup step, with a shield icon and a keep-it-safe warning ([c0da129](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c0da12924e7714538d773e98a68e829216f2fec4))
* delete, deactivate and reactivate agents; bill members by active day; simpler team list ([79ac198](https://github.com/tamidi-root/agent-fleet-monorepo/commit/79ac198b81523e60aa5250444e95e738d6ca5c4a))
* **fleet-host:** computer registration, removal and signed releases for Linux, macOS and Windows ([c5bfdbe](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c5bfdbe2f98f2b5125c1cb67e347aef5c2b4db6c))
* **fleet-host:** watch Slack and Lark per machine for its agents ([5133b16](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5133b1696c5d8987e3a26a6942d436d7d118ab0f))
* memory settings per agent: the company's setting is the default for agents set up from now on ([82902fb](https://github.com/tamidi-root/agent-fleet-monorepo/commit/82902fb40237109903f7749ff47c571ee3a96fc4))
* memory settings: platform or own AWS storage, per-agent access, embedding source ([29202ba](https://github.com/tamidi-root/agent-fleet-monorepo/commit/29202ba53676551653850f750c89b719002057cb))
* **projects:** agents on several projects, with each project's matters kept to it ([d98ad37](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d98ad37a987d10a0b9d5f17c8dffd00dde97bb51))
* required skills reach existing agents; publishing a required skill is a platform hotfix ([e32389d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e32389d9bc2d424d176531cdf10790b94d8ba0dc))
* switch memory storage between platform storage and your own AWS S3; connect AWS only through the console link ([78078cc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/78078ccb661b340f5675715177d511f59bba98c6))
* task loop with levels, hand-ins and reviews at every level ([25644a1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/25644a1cefb387def6052812f60c94f3d0be61f2))
* **tasks:** review in the chat, a five-column board, and feature tags ([10701e3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/10701e3015803052efb7c51b12299c88168dda9e))
* the product is called Agent Team ([923b774](https://github.com/tamidi-root/agent-fleet-monorepo/commit/923b774788ddc9393bcf498ef74972b36c47fc65))


### Bug Fixes

* **admin-web:** publishing no longer deprecates older versions; status colors; adoption series colors ([d4b88d7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d4b88d7943a4e3643221223308c5a3a3306ee807))
* **backend:** inbox items are never lost: an outbox per recipient, pointers after the commit, redelivery by the sweeper ([fca1c3d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/fca1c3d75c279b735c29bc399482f5d9783cdb35))
* **backend:** send the owner's replies to ask_owner as a list ([9fc3cd1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9fc3cd12824a7f7f3116c00d9e45592c41726394))
* **connectors:** agents write in Lark with lark_post, and never look for a Lark group in Slack ([d6af077](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d6af077ab3ca9e0f7fb1ff557da7981b39ec3d47))
* **connectors:** Lark sign-in asks for the app's scopes, and says its redirect ([c7657ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c7657cea5665551e6b9bb74dd90953fed4caeb93))
* **console:** send the board's feature filter to the backend ([0cab3ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0cab3ce9ad12da3760ddb0057c71a7216428dd55))


### Code Refactoring

* project channels store a provider (channelType) and one channelConfiguration object, read by switching on the provider ([b7c86b2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b7c86b2bfb9b482566e4140641b33580e58048bc))
