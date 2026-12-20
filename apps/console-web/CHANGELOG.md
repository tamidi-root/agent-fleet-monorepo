# Changelog

## [0.21.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.20.0...console-web-v0.21.0) (2026-12-19)


### Features

* **console-web:** direct agent chat has the compact composer (Enter = new line, only Send sends), phone inputs are 16px so iOS does not zoom ([6103f28](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6103f28d6bec36b907cc4dbef1aea3facfd1f0d1))


### Bug Fixes

* **agent-runtime:** tasks stop failing on reviews that can't pass, the step limit, and plans nobody approved ([#153](https://github.com/tamidi-root/agent-fleet-monorepo/issues/153)) ([67d5031](https://github.com/tamidi-root/agent-fleet-monorepo/commit/67d503155910285e50a543188db5433a9b8a7653))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.19.0 to 0.20.0
    * ui bumped from 0.7.2 to 0.8.0

## [0.20.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.19.0...console-web-v0.20.0) (2026-12-19)


### Features

* every agent of a role has the role's platform skills; the PM gives engineer work by availability ([#146](https://github.com/tamidi-root/agent-fleet-monorepo/issues/146)) ([23508a6](https://github.com/tamidi-root/agent-fleet-monorepo/commit/23508a6deb6fa5b8e7458b0192c0c2a5340371ee))


### Bug Fixes

* **console-web:** mobile Unlock passkey full width, Recovery code height, team chat follows the iOS keyboard ([ddbb630](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ddbb630362e567b9756076f7ac1d8012b6879583))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.18.0 to 0.19.0
    * ui bumped from 0.7.1 to 0.7.2

## [0.19.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.18.1...console-web-v0.19.0) (2026-12-18)


### Features

* **console-web:** a connector whose sign-in was lost shows on the side menu and in the list ([abea5e8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/abea5e8c7ce43ecb00f3b42705775376fe0a050d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.17.0 to 0.18.0

## [0.18.1](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.18.0...console-web-v0.18.1) (2026-12-16)


### Bug Fixes

* **console-web:** key screens (Unlock, recovery code) fit a 390px phone ([40bb1ff](https://github.com/tamidi-root/agent-fleet-monorepo/commit/40bb1ffeaa8b01d81105699e77278d38d50232f5))

## [0.18.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.17.1...console-web-v0.18.0) (2026-12-15)


### Features

* **backend:** store the last tagged member of a team thread on the server; client only reads it ([88b7e91](https://github.com/tamidi-root/agent-fleet-monorepo/commit/88b7e91dae628bc0a41b620d91a8bf61ddf2341a))
* **console-web:** Messenger-style mobile team chat input, Enter is a new line, paste to attach ([78fd82c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/78fd82c16c84bb72dae31799374a42ba74b0a872))
* **console-web:** route untagged team-thread messages to the last tagged member (default PM) ([c8db8b8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c8db8b84d64e0c629a038fc407ae43fb50b1338d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.16.0 to 0.17.0

## [0.17.1](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.17.0...console-web-v0.17.1) (2026-12-12)


### Bug Fixes

* **console:** footer keeps one layout in every language; chat header on one row ([#128](https://github.com/tamidi-root/agent-fleet-monorepo/issues/128)) ([8655633](https://github.com/tamidi-root/agent-fleet-monorepo/commit/86556330dd0ebafdd7b7655c0b9585272f0a7219))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * ui bumped from 0.7.0 to 0.7.1

## [0.17.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.16.0...console-web-v0.17.0) (2026-12-12)


### Features

* Focus Mode, one team chat per project ([#125](https://github.com/tamidi-root/agent-fleet-monorepo/issues/125)) ([9d428ea](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9d428ea4418d683bfa9d26a21d62e4d816287497))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.15.0 to 0.16.0
    * ui bumped from 0.6.2 to 0.7.0

## [0.16.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.15.2...console-web-v0.16.0) (2026-12-12)


### Features

* **console-web:** an agent's avatar and name open its chat; the chat panel stacks the other chats ([#119](https://github.com/tamidi-root/agent-fleet-monorepo/issues/119)) ([ca8bb2d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ca8bb2d5f1124d540b6a7bfdd639eb463650f3c7))
* project secrets, and secrets in messages kept and masked ([#122](https://github.com/tamidi-root/agent-fleet-monorepo/issues/122)) ([eaef6ee](https://github.com/tamidi-root/agent-fleet-monorepo/commit/eaef6ee3bebb784080e387f3d72604fa7e0d6c37))


### Bug Fixes

* images remembered, hand-in previews, PM work to engineers, held senders ([#117](https://github.com/tamidi-root/agent-fleet-monorepo/issues/117)) ([26c2263](https://github.com/tamidi-root/agent-fleet-monorepo/commit/26c2263577f4676e3e824de0c69fe33f14e78cde))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.14.1 to 0.15.0

## [0.15.2](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.15.1...console-web-v0.15.2) (2026-12-11)


### Bug Fixes

* **agent-runtime:** what an end-to-end order run found: resume, review evidence, files, one message per event ([#109](https://github.com/tamidi-root/agent-fleet-monorepo/issues/109)) ([7f73d0b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/7f73d0bda20104ec6b731197adf1be0107c6243d))

## [0.15.1](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.15.0...console-web-v0.15.1) (2026-12-11)


### Bug Fixes

* **agent-runtime:** a failed task says why, its next try sees the error, and the tenant owner can try it again ([#102](https://github.com/tamidi-root/agent-fleet-monorepo/issues/102)) ([8bd95fc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8bd95fcf22b9293bbd5137a791eec1da97e1b496))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.14.0 to 0.14.1

## [0.15.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.14.0...console-web-v0.15.0) (2026-12-10)


### Features

* **channels:** Google Chat for agents, received over Pub/Sub on the agent's computer ([#82](https://github.com/tamidi-root/agent-fleet-monorepo/issues/82)) ([13733ad](https://github.com/tamidi-root/agent-fleet-monorepo/commit/13733adc464eb0be65e5271a129c4a649d461559))
* **connectors:** read the tenant owner's Google Chat, read-only ([#83](https://github.com/tamidi-root/agent-fleet-monorepo/issues/83)) ([0c13517](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0c1351784e809a931e8bfd59d75561ce18c6a443))


### Bug Fixes

* agent runs cost less, follow-ups and answers reach their work ([#80](https://github.com/tamidi-root/agent-fleet-monorepo/issues/80)) ([90f71fb](https://github.com/tamidi-root/agent-fleet-monorepo/commit/90f71fb635a2cc492dd7169c620cbe1340f97005))
* **backend:** @clairejs/core 3.9.8, so a cold start that couldn't reach the database retries its init ([#85](https://github.com/tamidi-root/agent-fleet-monorepo/issues/85)) ([eb6190a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/eb6190ad04b495ad69b372311636456fe3bd6a7d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.13.0 to 0.14.0
    * ui bumped from 0.6.1 to 0.6.2

## [0.14.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.13.1...console-web-v0.14.0) (2026-12-10)


### Features

* **billing:** stop charging for computers ([#74](https://github.com/tamidi-root/agent-fleet-monorepo/issues/74)) ([660ced4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/660ced41a96580ed647ca14f1b08ae975d1a63d7))
* **console-web:** list a LiteLLM proxy's models to pick from ([#75](https://github.com/tamidi-root/agent-fleet-monorepo/issues/75)) ([0bd34dd](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0bd34dd2560d9a8cc52ea1263661e1dbba43ae6f))
* Plane connector: the tenant owner types its MCP server's address and signs in; projects pick Plane projects ([#76](https://github.com/tamidi-root/agent-fleet-monorepo/issues/76)) ([32f4c0f](https://github.com/tamidi-root/agent-fleet-monorepo/commit/32f4c0fa9dca0d208d117d70730ce39c39c2b10a))
* Plane signs in with a personal access token or a sign-in that lands on localhost ([#77](https://github.com/tamidi-root/agent-fleet-monorepo/issues/77)) ([491053b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/491053bceea47cf48ded0fca994a6ec8b2f14976))


### Bug Fixes

* **console-web:** connector sign-in dialog and access icons ([#79](https://github.com/tamidi-root/agent-fleet-monorepo/issues/79)) ([339aaf8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/339aaf86a061703cc40444a54ac689f6f41ca815))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.12.0 to 0.13.0
    * ui bumped from 0.6.0 to 0.6.1

## [0.13.1](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.13.0...console-web-v0.13.1) (2026-12-09)


### Bug Fixes

* staging runtime version shows it is staging; the agent's browser keeps Google sign-ins; no vertical scroll in the tab strip ([#70](https://github.com/tamidi-root/agent-fleet-monorepo/issues/70)) ([cfebc7a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/cfebc7ad62032305d841643e4ac0f245f2a54d1c))

## [0.13.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.12.0...console-web-v0.13.0) (2026-12-09)


### Features

* **console:** setup links open in a new tab; the browser hand-over shows its tabs ([#69](https://github.com/tamidi-root/agent-fleet-monorepo/issues/69)) ([b37a379](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b37a3790c46e31b4abe0c73a145e1e126464613c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.11.0 to 0.12.0
    * ui bumped from 0.5.0 to 0.6.0

## [0.12.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.11.2...console-web-v0.12.0) (2026-12-09)


### Features

* agents read the tenant owner's inboxes over IMAP, read-only ([#62](https://github.com/tamidi-root/agent-fleet-monorepo/issues/62)) ([aab3817](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aab3817c43c07b0a1b8e1dd38cd03021abdfc71a))
* mail discovery always looks up; busy state on every form ([#64](https://github.com/tamidi-root/agent-fleet-monorepo/issues/64)) ([f2edb7b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f2edb7b0b7477de14e26b7129dc1610db1314520))


### Bug Fixes

* Telegram group mentions reach the agent; a chain confirmation names who it confirms ([#60](https://github.com/tamidi-root/agent-fleet-monorepo/issues/60)) ([99aa64b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/99aa64bdaf2abc9b5a9b23d1b954ea77651e1263))
* **ui:** standard field style everywhere; remove actions use the danger color ([#66](https://github.com/tamidi-root/agent-fleet-monorepo/issues/66)) ([27dc374](https://github.com/tamidi-root/agent-fleet-monorepo/commit/27dc374c5407820241e745fec9ac7245809f53de))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.10.0 to 0.11.0
    * ui bumped from 0.4.1 to 0.5.0

## [0.11.2](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.11.1...console-web-v0.11.2) (2026-12-08)


### Bug Fixes

* a Telegram app's status recovers after a network blip; versions show as "runtime 0.11.0" ([#59](https://github.com/tamidi-root/agent-fleet-monorepo/issues/59)) ([d19f0ee](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d19f0ee2f48c19ccd274a5298930973999c6fdfc))
* **console:** confirm a task's cancellation in a dialog, not inline ([#57](https://github.com/tamidi-root/agent-fleet-monorepo/issues/57)) ([13f0701](https://github.com/tamidi-root/agent-fleet-monorepo/commit/13f07013c48b6a8843ffa5eae5eeaef9252e46af))

## [0.11.1](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.11.0...console-web-v0.11.1) (2026-12-08)


### Bug Fixes

* **console:** tasks list, side menu, task history and knowledge state tidied ([#55](https://github.com/tamidi-root/agent-fleet-monorepo/issues/55)) ([2f42bcf](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2f42bcf7abb24561972a421e67e549b3a96467ff))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * ui bumped from 0.4.0 to 0.4.1

## [0.11.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.10.0...console-web-v0.11.0) (2026-12-08)


### Features

* **console:** tasks move to Activities & Tasks: every project's and those on none, board or list, paginated, by project, feature and date ([#52](https://github.com/tamidi-root/agent-fleet-monorepo/issues/52)) ([bc3e038](https://github.com/tamidi-root/agent-fleet-monorepo/commit/bc3e038254e6a49a530d49bf9eabdb840c0a86f8))
* the tenant owner marks a task in review, blocked or failed as done or cancelled; cancelling cancels its open subtasks; the board leaves cancelled tasks out ([#54](https://github.com/tamidi-root/agent-fleet-monorepo/issues/54)) ([f2e984d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f2e984d5dc9b78cc4e6a5ee089be73ba89c4c986))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.9.0 to 0.10.0

## [0.10.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.9.0...console-web-v0.10.0) (2026-12-08)


### Features

* **console:** chat message references (task, reply) and larger avatar borders ([#47](https://github.com/tamidi-root/agent-fleet-monorepo/issues/47)) ([91629ca](https://github.com/tamidi-root/agent-fleet-monorepo/commit/91629ca6b219dcfc6a94a86d221eebee49fd3c6c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.8.0 to 0.9.0

## [0.9.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.8.0...console-web-v0.9.0) (2026-12-08)


### Features

* **console:** unified agents table, knowledge row and task round layout; fix project memory graph ([#45](https://github.com/tamidi-root/agent-fleet-monorepo/issues/45)) ([b7705e2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b7705e291624e3a0c0bc7d95a50828abc3aa448b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.7.0 to 0.8.0
    * ui bumped from 0.3.0 to 0.4.0

## [0.8.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.7.0...console-web-v0.8.0) (2026-12-08)


### Features

* agents' spend and spending-cap stops on My team; drop project budgets; environments become project knowledge ([#43](https://github.com/tamidi-root/agent-fleet-monorepo/issues/43)) ([8f3e20b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8f3e20b5c6d61927d810d24e84f2099017377f9e))
* one internal channel with files; files delivered and read on demand ([#39](https://github.com/tamidi-root/agent-fleet-monorepo/issues/39)) ([e652131](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e652131e262aacfe271facfd6b4fd44d7d5b54ee))


### Bug Fixes

* console UI fixes; PM connector tokens; git-only connections ([#41](https://github.com/tamidi-root/agent-fleet-monorepo/issues/41)) ([a397822](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a397822d383dc9bfdc7fd7f27237068718efd8f6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.6.0 to 0.7.0

## [0.7.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.6.1...console-web-v0.7.0) (2026-12-07)


### Features

* **agent-runtime:** agents open files sent on Slack, Lark and Telegram ([#36](https://github.com/tamidi-root/agent-fleet-monorepo/issues/36)) ([21ee6c0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/21ee6c0cfa36c72c23eb1cda1045edc4cea6b6e9))
* **console:** show connected chat channel icons on the team list ([#33](https://github.com/tamidi-root/agent-fleet-monorepo/issues/33)) ([5389181](https://github.com/tamidi-root/agent-fleet-monorepo/commit/538918183e294dcbb1473632856fe17507bb6900))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.5.1 to 0.6.0

## [0.6.1](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.6.0...console-web-v0.6.1) (2026-12-07)


### Bug Fixes

* a project's code hosts are not reduced to one ([#32](https://github.com/tamidi-root/agent-fleet-monorepo/issues/32)) ([b59a799](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b59a799b4e0a237380fe780d671653242e4a6100))
* **connectors:** GitHub connector without an organization field ([#29](https://github.com/tamidi-root/agent-fleet-monorepo/issues/29)) ([a32851d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a32851d7c80f6d46ebd06c13f0e3603422ada36f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.5.0 to 0.5.1

## [0.6.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.5.0...console-web-v0.6.0) (2026-12-07)


### Features

* **connectors:** GitHub signs in with our GitHub App and a code (device flow) ([#25](https://github.com/tamidi-root/agent-fleet-monorepo/issues/25)) ([e637ba0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e637ba0ec0ba79a07043c3f859708f1b4d867bf2))


### Bug Fixes

* **connectors:** the secretary gets her access company-wide; a project's connector is picked from a real list ([#27](https://github.com/tamidi-root/agent-fleet-monorepo/issues/27)) ([445c24e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/445c24ed8c4adbddca95cf8b2ab42960b7b02ef7))
* console polish, chat panel strip, connector fixes, no git key tick ([#28](https://github.com/tamidi-root/agent-fleet-monorepo/issues/28)) ([0763628](https://github.com/tamidi-root/agent-fleet-monorepo/commit/076362807a1ea914732cbf1776158de14de4c699))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.4.0 to 0.5.0
    * ui bumped from 0.2.0 to 0.3.0

## [0.5.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.4.0...console-web-v0.5.0) (2026-12-07)


### Features

* **connectors:** Azure DevOps in two steps; drop the connector scope step ([#22](https://github.com/tamidi-root/agent-fleet-monorepo/issues/22)) ([25afa24](https://github.com/tamidi-root/agent-fleet-monorepo/commit/25afa243e9f66cec7521aacae8911378cd89ede8))
* **skills:** skill packs as their own records; remove the e2e suite ([#23](https://github.com/tamidi-root/agent-fleet-monorepo/issues/23)) ([f130b74](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f130b742c006825164f9b6ce548f00debbacfa79))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.3.0 to 0.4.0

## [0.4.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.3.0...console-web-v0.4.0) (2026-12-07)


### Features

* **billing:** tax invoice info for tenants, default buyer and line items for admin ([#12](https://github.com/tamidi-root/agent-fleet-monorepo/issues/12)) ([e3000ec](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e3000ec343411d74fd130a80e00f374b862a256f))
* **channels:** tag input for Telegram allowed lists; drop docker-in-sandbox ([#10](https://github.com/tamidi-root/agent-fleet-monorepo/issues/10)) ([09d5d43](https://github.com/tamidi-root/agent-fleet-monorepo/commit/09d5d431b0f5852f5b8dbee65a4101f5e9f1b994))
* **channels:** Telegram for agents, with allowed people and groups, and config sync over the wake socket ([#9](https://github.com/tamidi-root/agent-fleet-monorepo/issues/9)) ([aa63380](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aa63380f90081004d05ae519f075328434f827c7))
* **chat:** agents wake at once, unread badge, reply chime, presence and typing ([#8](https://github.com/tamidi-root/agent-fleet-monorepo/issues/8)) ([27d1d54](https://github.com/tamidi-root/agent-fleet-monorepo/commit/27d1d54e94a4539d0e4e4db7d87e8d39ea5a0ffc))
* **connectors:** tenant owner signs in once, secretary keeps tokens; PM owns PRs, engineers git only ([#17](https://github.com/tamidi-root/agent-fleet-monorepo/issues/17)) ([08ae34f](https://github.com/tamidi-root/agent-fleet-monorepo/commit/08ae34f00390f2f3240588f158217500b00f36b0))
* **console-web:** home page encryption diagram and what the platform can read ([#18](https://github.com/tamidi-root/agent-fleet-monorepo/issues/18)) ([de2740a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/de2740a1ea1609c69d28ec13b78a8eb5b34b9137))
* **jobs:** reminders, and times read in the asker's confirmed time zone ([#11](https://github.com/tamidi-root/agent-fleet-monorepo/issues/11)) ([bae3ca0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/bae3ca046c1dc16ec3a11cc8fd6b26f888bd6c0e))
* **knowledge:** console processing states, knowledge graph and search, admin file limits ([#16](https://github.com/tamidi-root/agent-fleet-monorepo/issues/16)) ([74ce6a1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/74ce6a1d15bea5bb5bcb95efdb1dba7246346dd3))
* **knowledge:** process knowledge and files into shared memory ([#15](https://github.com/tamidi-root/agent-fleet-monorepo/issues/15)) ([41f2abc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/41f2abc8dcd050222a888af3a97b3e9e1cbffc66))
* **memory:** shared company and project memory layers ([#13](https://github.com/tamidi-root/agent-fleet-monorepo/issues/13)) ([635f796](https://github.com/tamidi-root/agent-fleet-monorepo/commit/635f7969da12105e42683be37aae56ccdc56f9e5))
* skills — packs and role skills, admin Add a skill, draft delete, agents load skills on demand; drop needs ([#19](https://github.com/tamidi-root/agent-fleet-monorepo/issues/19)) ([d35eae3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d35eae3e1e6c2970d5514f82b1bd81565c08bc32))
* **tasks:** board shows the last 14 days; paged all-tasks page with a project filter ([#14](https://github.com/tamidi-root/agent-fleet-monorepo/issues/14)) ([5e7ccb9](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5e7ccb9227513d360424159a7bd655aef532af14))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.2.0 to 0.3.0

## [0.3.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.2.0...console-web-v0.3.0) (2026-12-06)


### Features

* **console-web:** bigger avatars on the team list ([2861131](https://github.com/tamidi-root/agent-fleet-monorepo/commit/28611316113d6b89b679e389354b6ea7f8b1ceae))
* **console-web:** Buy mana is a primary button in the Usage & Billing header ([8dfdf7b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8dfdf7b118d2fbe473048152e1352a871a6ad398))
* **console-web:** clearer transfer details with copy buttons; mana is called AI credits (vi: AI token) ([9a49007](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9a49007c14992bfebbd9cf72be191b7f1cc699cb))
* **console-web:** computers empty state with a large computer icon ([687cfd0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/687cfd0590665e1d6eaa9cbcdfe3194692d387d6))
* **console-web:** connectors empty state with a large connector icon ([c52e2cc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c52e2cc476b8409eff73ad953edbef1dbee610bc))
* **console-web:** delete a project without tasks, confirmed by typing its name ([d338adc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d338adcb5c68e1abc49b6b549d8bc5217c2cad1e))
* **console-web:** Give computer button on the secretary card ([9f1a6d3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9f1a6d3cce556c55bbb415701c2b785ea320e96b))
* **console-web:** larger avatars on the team list ([1848baa](https://github.com/tamidi-root/agent-fleet-monorepo/commit/1848baaf762fa0a546478402bea190b14e7c79c8))
* **console-web:** red Activities badge counting open Need-attention items ([2587401](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2587401c2f1bc715b25b2b9df7d609b5313944e9))
* **console-web:** team list by role (PMs first), then join date ([6d0c272](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6d0c272733823f677c249d4e16bb2d0fbef83373))


### Bug Fixes

* **console-web:** chat without an agent key links to the agent's computer setup ([4f114e4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/4f114e4c4565fc9881affcc8fd942250a8d6b10f))
* **console-web:** Give computer button on the secretary card without the stray label ([864d68b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/864d68b0db65d5279cd7206d82ed1c273dd6cd61))
* **console-web:** mobile — page no wider than the screen (sr-only, bills table), full-width hero buttons, short pages keep a slim top bar ([1e60d42](https://github.com/tamidi-root/agent-fleet-monorepo/commit/1e60d42e1431e60ecdd0df7aa69ad9a4a6e4e08a))
* **console-web:** mobile layout — hamburger menu, landing footer resources, full-width grids, activity rows, knowledge header ([597a337](https://github.com/tamidi-root/agent-fleet-monorepo/commit/597a337b9ed8b3d30f7e9431441537c4c36b895a))
* **console-web:** Need attention tab count as the red badge, like the side menu ([228bca7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/228bca708cc32bd385d6d8dd2efe9ac5e48405dd))
* **console-web:** one add button on the computers and connectors pages (e2e) ([26fd361](https://github.com/tamidi-root/agent-fleet-monorepo/commit/26fd361fdc2199be20a46e96a4e2e01b235ebfaf))
* **console-web:** secretary card opens the agent only from its avatar and name ([90f76fa](https://github.com/tamidi-root/agent-fleet-monorepo/commit/90f76fa825c24433d01a8cfd985ef44788404043))
* **console-web:** shorter computers help, with a note to use trusted machines ([c8cde9e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c8cde9e9716fc277dc675c6f8e37abe85c658e83))
* **console-web:** vi wording of the trusted-machine note ([ccc012d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ccc012de8c6d8145d72a6db9cbcac51a9659dcad))
* **console-web:** vi: máy → máy tính for computers ([8e24194](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8e24194fa5a29d17977690ad23ad5811f64b4219))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from 0.1.0 to 0.2.0
    * ui bumped from 0.1.0 to 0.2.0

## [0.2.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.1.0...console-web-v0.2.0) (2026-12-06)


### ⚠ BREAKING CHANGES

* fleet-host register needs --tenant-key; AI provider keys and mailbox passwords are sent as sealed envelopes, no longer as plain values.
* project goals, knowledge items and channel configurations are envelopes in the API and the database; plain values are removed by the migration.
* ProjectChannelType is now ChannelProvider; a channel's type, space, target, branch, azureProject and option flags move into channelConfiguration. Existing channels are not migrated.

### Features

* **admin-web:** role skills can be available (offered, not pre-selected) ([af13d63](https://github.com/tamidi-root/agent-fleet-monorepo/commit/af13d63618d2f40add9042d17959fd5fa79b8b04))
* agent keys made in the owner's browser; no pairing code ([d02c0ec](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d02c0ec810ace81127eb6791c86807806ab13253))
* agent keys, key sync and secret cards ([0a1fc66](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0a1fc660770d9935263e109b9251a1bc813df6cb))
* agent memory handed over to a new computer's key, and View memory as a graph ([37c51ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/37c51ce761bdafbb901f756bc4a22f9f1af74432))
* **agent-chat:** each agent is its own Slack and Lark app, pushed to the agent's computer ([85e90f0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/85e90f0f39f88e0f29f640ba01d07e62c4dd6b29))
* **agent-runtime:** agents know who writes on Slack and take their photo and profile from the platform ([00e3e1b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/00e3e1b49837f1bfae50d11901478bce41450b5b))
* **agent-runtime:** ask the owner for captcha help, with a Need attention item ([cfeb197](https://github.com/tamidi-root/agent-fleet-monorepo/commit/cfeb19756deea264a6e0ab18e3077997c032d3b5))
* **agent-runtime:** memory ontology with a profile per role ([55fffa0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/55fffa0603c35eae10a812140f2149070fe9efae))
* agents connect to MCP servers themselves; publish the runtime image ([87bd6e8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/87bd6e883874b7d5c8ae13153732497f75fb39d8))
* agents have no email: no mailbox, no company email domain, no email channel ([b84b464](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b84b4641935b43e768e99a798a2914533ba6bf88))
* agents' pictures and skill counts on project screens ([589b360](https://github.com/tamidi-root/agent-fleet-monorepo/commit/589b360c2663956feda494e4d1e77c2a970d4723))
* **agents:** agents keep their browser sign-ins and connect to Slack with their own token ([9f622d4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9f622d42b5ff2a725ea849882f2e4aea723bc1af))
* **agents:** agents sign in to their mailbox themselves and fetch emailed sign-in codes ([4de1536](https://github.com/tamidi-root/agent-fleet-monorepo/commit/4de1536ddd794f6f9e6756f0bbf9ef7d629b64ff))
* **agents:** the owner takes over an agent's browser to pass a captcha ([06a9a52](https://github.com/tamidi-root/agent-fleet-monorepo/commit/06a9a52fe705755855d8a2ffff71348300bf81e5))
* **backend:** platform tokens: companies and agents on the platform LiteLLM, provider order of use, and mana bought by bank transfer ([829e299](https://github.com/tamidi-root/agent-fleet-monorepo/commit/829e299a39a72108c96c85c9a1daa032cf7d5d7f))
* **billing:** a refresh button on the Mana left card reads the company's spend now and saves the balance ([3044335](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3044335cc6fecdff69c5238dda290be980f66b6b))
* **billing:** own-key spend by part on the bill, reported by the agents ([52f2302](https://github.com/tamidi-root/agent-fleet-monorepo/commit/52f23023dd207de3b7975c610f52ff67e26e900b))
* **browser:** the owner picks the hand-over's picture quality and can hear the page ([8bab8f2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8bab8f2e5f58cc877d6b189cd8a9e1005d8061d7))
* company encryption key and encrypted project content ([94c7743](https://github.com/tamidi-root/agent-fleet-monorepo/commit/94c774395e01e9b9fae6298dfb77859c34fa2186))
* confirm agent keys with a pairing code from the computer ([0a9b227](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0a9b2272f781c0912940da8a31e5f8f01d1d31f6))
* connectors, computers page and OpenHands inner loop ([86e4b90](https://github.com/tamidi-root/agent-fleet-monorepo/commit/86e4b90ef459f6004b1e86304b246ea09a1f4b60))
* **connectors:** Slack app template, Slack's MCP server, no secretary rollout ([6339668](https://github.com/tamidi-root/agent-fleet-monorepo/commit/633966809832be05d410fec7166d2d71d7805995))
* **connectors:** Slack messages reach agents over the company app's Socket Mode ([2e8fdbc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2e8fdbc1405062c008e3578acbf880c0fe42adbf))
* console chat with agents, and a first agent runtime ([b839fef](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b839fef71039956201a0c9f6d590789768a136a8))
* **console-web:** a Knowledge page with Company and Projects tabs ([17eb598](https://github.com/tamidi-root/agent-fleet-monorepo/commit/17eb598c92f381a41b909b1ca3545d22da3cee20))
* **console-web:** add a connector in four steps, with the providers' logos ([51a822c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/51a822ce7cc47383b768621ce50b112beedc1fad))
* **console-web:** AI provider removal in a confirm modal; allowed models below a divider with Edit models top right ([74c2286](https://github.com/tamidi-root/agent-fleet-monorepo/commit/74c228663948a937d68eb77aad6c5e028332df80))
* **console-web:** AI providers in order of use with drag and drop, Platform tokens with mana left, Buy mana by bank transfer, and mana on the company page ([348b24e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/348b24e49c5575135e56b07f392285d957e9bff1))
* **console-web:** Billing menu with monthly bills, bill detail with mana per agent and part, Pay by bank transfer, overdue banner; admin Platform tokens tab ([e25d766](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e25d766f307a965511c6345c54d017e54b99765c))
* **console-web:** chat messages are queued and sent behind the owner's typing ([e52de13](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e52de135b6c065d1ebe7e1b29955f76cfeb12fb8))
* **console-web:** company console from the design canvas ([9a4f458](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9a4f4588e2ce7c47a8db268e8152c7534e2e59e3))
* **console-web:** computer picker and confirmations in modals; one computer per agent, no moving ([3fe0931](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3fe09310d2db86d714ce871be7499f66a14a4004))
* **console-web:** connector fields with examples, hints and checks ([8cf32c3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8cf32c315c01d70fc5b314be820e0524747f676a))
* **console-web:** dismiss a finished memory move's notice, kept on the server; drop the access line from the Memory tab ([f74d60e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f74d60e3c1f251f6f1fb2aa4701ad249369f513f))
* **console-web:** edit a connector's name, details, secret and access ([df2b11b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/df2b11b14c60b5155b9b07ad5c251536b52a488a))
* **console-web:** Knowledge & Skills, with a Skills tab for the company's own skills ([dda2fc4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/dda2fc460dd325e2f0b075c9a63b25ea86170fba))
* **console-web:** open a chat image full size in a previewer ([47efa2d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/47efa2d0d2d2d261f7b1fcfda2365546809bfe02))
* **console-web:** show the agent's runtime version and build in the computer card ([2dc4d27](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2dc4d271efede82f6f40080b7ce6e0a1de0b7ed4))
* **console-web:** straight to the company after sign-in, avatars, inline editing without layout jumps ([d3e1852](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d3e1852d442e893654900f40e437c25fbe92552d))
* **console-web:** Team comes right after Computers in the menu ([db6feef](https://github.com/tamidi-root/agent-fleet-monorepo/commit/db6feefc032fec66b4f200bb1260f4bdbe9d914e))
* **console-web:** Terms of Service and Privacy Policy pages, linked from sign-up and sign-in ([f468a08](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f468a0823882a853b20c3eff9e0a82085a45efc2))
* **console-web:** the agent chat loads 20 messages at a time, older ones as it is scrolled up ([b6eaa2a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b6eaa2adc1545c5ebf04ea5da6095e5297413498))
* **console-web:** views refresh on live events instead of polling ([ef64e31](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ef64e315285ef887882125f9f99b0e1f6725af0e))
* **console:** a task board on the project page ([511437d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/511437d9611d3c0522eacf4043b597d548acdaf5))
* **console:** budget limits edit with Edit, Cancel and Save; bill statuses in semantic colours ([5ce1cf2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5ce1cf2e26ce382715270a6048c80ae652b9f23f))
* **console:** budget limits move to a Usage & Billing tab; "My team" in the menu ([b68cb90](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b68cb9003b43aa83e67113afa849acb51ff676c1))
* **console:** chat in a side panel, and a clearer task dialog ([c67a4f4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c67a4f4c38a67ae36749d88c00de424db3f2fb15))
* **console:** edit an agent's profile and budget in dialogs ([4f76e56](https://github.com/tamidi-root/agent-fleet-monorepo/commit/4f76e56acb9c568000353a971de72ef808f05642))
* **console:** landing page footer with the company name and the Terms and Privacy links ([92998cc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/92998cc0019c8661bd68bb9f150b52d616493882))
* **console:** landing page header reads "Agent Team · For solo entrepreneurs" ([bf98a45](https://github.com/tamidi-root/agent-fleet-monorepo/commit/bf98a45de7438ced0496e82e0ea397b8a1f76a93))
* **console:** landing page org line: secretary Lisa, PM Nathan, engineers Alex and Chris ([ef3c297](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ef3c2977dea2a00eb37b75da5b71cf3687e1401e))
* **console:** light/dark and language switches in the landing page header ([8486ed4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8486ed435ff47c50c4f80036c5f7782d74aa4188))
* **console:** shorter landing page hero text ([c5b7d37](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c5b7d3759d24eae640fd6eb5d2edd75ea9873973))
* **console:** stronger encryption promise on the key setup step, with a shield icon and a keep-it-safe warning ([c0da129](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c0da12924e7714538d773e98a68e829216f2fec4))
* **console:** the home page offers "Go to console" when this device has a session ([da182e7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/da182e733352ce92121c830e9ad48f287823cd44))
* **console:** Usage & Billing page shows the spend and mana left ([9088820](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9088820e8391e8b4b0a34ec8f9d832eec9478968))
* **console:** Vietnamese tagline reads "Dành cho nhà khởi nghiệp độc lập" ([a33cd61](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a33cd613cbbd491c3249f9970c28ba5f8b090174))
* delete, deactivate and reactivate agents; bill members by active day; simpler team list ([79ac198](https://github.com/tamidi-root/agent-fleet-monorepo/commit/79ac198b81523e60aa5250444e95e738d6ca5c4a))
* **fleet-host:** computer registration, removal and signed releases for Linux, macOS and Windows ([c5bfdbe](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c5bfdbe2f98f2b5125c1cb67e347aef5c2b4db6c))
* **fleet-host:** watch Slack and Lark per machine for its agents ([5133b16](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5133b1696c5d8987e3a26a6942d436d7d118ab0f))
* memory settings per agent: the company's setting is the default for agents set up from now on ([82902fb](https://github.com/tamidi-root/agent-fleet-monorepo/commit/82902fb40237109903f7749ff47c571ee3a96fc4))
* memory settings: platform or own AWS storage, per-agent access, embedding source ([29202ba](https://github.com/tamidi-root/agent-fleet-monorepo/commit/29202ba53676551653850f750c89b719002057cb))
* **projects:** agents on several projects, with each project's matters kept to it ([d98ad37](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d98ad37a987d10a0b9d5f17c8dffd00dde97bb51))
* switch memory storage between platform storage and your own AWS S3; connect AWS only through the console link ([78078cc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/78078ccb661b340f5675715177d511f59bba98c6))
* task loop with levels, hand-ins and reviews at every level ([25644a1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/25644a1cefb387def6052812f60c94f3d0be61f2))
* **tasks:** review in the chat, a five-column board, and feature tags ([10701e3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/10701e3015803052efb7c51b12299c88168dda9e))
* the product is called Agent Team ([923b774](https://github.com/tamidi-root/agent-fleet-monorepo/commit/923b774788ddc9393bcf498ef74972b36c47fc65))
* **ui:** a shared loading animation, 0s and 1s flowing down with a Loading… label, instead of … on every loading page ([24d5c07](https://github.com/tamidi-root/agent-fleet-monorepo/commit/24d5c0773f57dad9161d084540ad385a23173418))
* **ui:** Lucide icons everywhere, a little larger in the side menu ([82e93cb](https://github.com/tamidi-root/agent-fleet-monorepo/commit/82e93cbd3b6455c637a55dc04482085976fcdf78))


### Bug Fixes

* **admin-web:** skill page and hire forms tolerate a backend without available skills ([d32de00](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d32de004cd0ed970494f1e226eeea5045ad373e5))
* **connectors:** Lark sign-in asks for the app's scopes, and says its redirect ([c7657ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c7657cea5665551e6b9bb74dd90953fed4caeb93))
* **console-web:** align the key confirm and chat composer controls ([9eed10a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9eed10a199a98cd4d1affe5a6fc5a6546301e140))
* **console-web:** computers table fits without scrolling; real RAM usage on macOS ([3a45c4c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3a45c4cee936bb4d2ecb9f8cdd1e4f0fa7a5082d))
* **console-web:** in Vietnamese, agents are employees ("nhân viên"), not "tác tử" or "agent" ([706c6fd](https://github.com/tamidi-root/agent-fleet-monorepo/commit/706c6fd9d890b779e241daa7ee48365e640cf94c))
* **console-web:** style the connectors pages like the rest of the console ([093287d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/093287dbffde8e8ff5bdefe18c8ffe3e36084737))
* **console-web:** task modal header spans the body, Accept result acts at once after Request changes; chat from activities shows the agent's avatar ([a0761f8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a0761f8b91368708954221416279d642a95aee99))
* **console-web:** the chat fills the viewport and work is asked for in it ([c4474d3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c4474d3b9e32eb3127b642c478c60300ea32ea2f))
* **console-web:** the Message buttons open the agent's chat ([b797994](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b79799431844153f5576658dbafae8f9b065a72c))
* **console-web:** the Slack app template asks for search:read, so the chat watch finds mentions in channels ([0bac0bd](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0bac0bdff3736ae3935a5580a6fd87e9a3ac6826))
* **console-web:** the Slack app template asks for users.profile:read too ([2989ba8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2989ba88dd106982d8f33ccb06bf550468cea055))
* **console-web:** the Slack app template turns on Slack's MCP server for the app ([fcb4184](https://github.com/tamidi-root/agent-fleet-monorepo/commit/fcb4184e7950fdf6437f2d1c2597556554a8963a))
* **console-web:** View memory says when the memory files couldn't be opened instead of showing it empty ([e4b647e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e4b647e349ded0aab55756942d9c2c4cbcfe6d6f))
* **console:** clamp an agent's personality to a few lines, and a taller editor ([0b6e1ef](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0b6e1ef63da3beb9eec3b95615a340b69c3bd377))
* **console:** key setup warning says we can't help recover the data ([2add909](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2add9097efcf9fc57a7e48a47412b2489751bb5b))
* **console:** the browser viewer in the design tokens, no "not linked" on projects ([39df65d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/39df65d02c4d2bcc076273aaebf67ee0e137255e))
* **console:** Vietnamese key setup text says "bản đã mã hóa" ([2423a16](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2423a161fe4d5a33c66003e2b673b8f224f5bbc0))
* **console:** wrap long chat messages, and agents' pictures in activities ([1f9ea1b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/1f9ea1b1cf0bb4451c31aa9e4a84eb32fcd7769c))
* **ui:** text fields show focus as their own green border instead of a ring; search boxes fit their placeholder; Company profile and setup cards align ([27f2d28](https://github.com/tamidi-root/agent-fleet-monorepo/commit/27f2d28ac042c4ef5e5a7da657f66e3b21d0ef77))


### Code Refactoring

* project channels store a provider (channelType) and one channelConfiguration object, read by switching on the provider ([b7c86b2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b7c86b2bfb9b482566e4140641b33580e58048bc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from * to 0.1.0
    * ui bumped from * to 0.1.0
