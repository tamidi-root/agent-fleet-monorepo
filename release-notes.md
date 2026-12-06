:robot: I have created a release *beep* *boop*
---


<details><summary>admin-web: 0.2.0</summary>

## [0.2.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/admin-web-v0.1.0...admin-web-v0.2.0) (2026-12-06)


### Features

* **admin-web:** billing setup: payout account linked with SePay, e-invoice provider account ([986a2e2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/986a2e292fac4908a39e9e6602b6980ebf4206cd))
* **admin-web:** platform admin with its own Google sign-in ([6144b25](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6144b256ddde6a3945db69e8a0ac4338b3d418b9))
* **admin-web:** role defaults are edited with a dropdown per cell ([7b12860](https://github.com/tamidi-root/agent-fleet-monorepo/commit/7b12860d890f68d8ae00b3ef63691c424fa43126))
* **admin-web:** role skills can be available (offered, not pre-selected) ([af13d63](https://github.com/tamidi-root/agent-fleet-monorepo/commit/af13d63618d2f40add9042d17959fd5fa79b8b04))
* **admin-web:** sidebar footer without the admin email and role line ([6f8d987](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6f8d9873e49cd1e4589e497100992ebf52edde38))
* **admin-web:** skill page with versions first, version and About dialogs, Adoption card ([e041cbe](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e041cbe3d35bfeb7d98ebb60d976c9e5c751895d))
* **admin-web:** system settings as Limits, Pricing and Billing tabs; quote currency and ratio ([aea4043](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aea40430a8e6a83974ed4fcc492f4126f626539e))
* **admin-web:** version editor without the after-publishing card, actions in the page header ([0a7ce41](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0a7ce413649d0c38ffead60ee8bfcf04273c3785))
* **admin:** Billing page with bills across tenants, bill breakdown and a payment log ([75766be](https://github.com/tamidi-root/agent-fleet-monorepo/commit/75766be1cbe0886f9b13edb4912f36f909d77b97))
* **admin:** restriction and bills on the tenant page, mark a bill paid by hand ([d516895](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d516895411f4a5a52af159f533f047fe3f502031))
* agents have no email: no mailbox, no company email domain, no email channel ([b84b464](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b84b4641935b43e768e99a798a2914533ba6bf88))
* confirm agent keys with a pairing code from the computer ([0a9b227](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0a9b2272f781c0912940da8a31e5f8f01d1d31f6))
* **console-web:** Billing menu with monthly bills, bill detail with mana per agent and part, Pay by bank transfer, overdue banner; admin Platform tokens tab ([e25d766](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e25d766f307a965511c6345c54d017e54b99765c))
* **console-web:** straight to the company after sign-in, avatars, inline editing without layout jumps ([d3e1852](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d3e1852d442e893654900f40e437c25fbe92552d))
* delete, deactivate and reactivate agents; bill members by active day; simpler team list ([79ac198](https://github.com/tamidi-root/agent-fleet-monorepo/commit/79ac198b81523e60aa5250444e95e738d6ca5c4a))
* required skills reach existing agents; publishing a required skill is a platform hotfix ([e32389d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e32389d9bc2d424d176531cdf10790b94d8ba0dc))
* the product is called Agent Team ([923b774](https://github.com/tamidi-root/agent-fleet-monorepo/commit/923b774788ddc9393bcf498ef74972b36c47fc65))
* **ui:** a shared loading animation, 0s and 1s flowing down with a Loading& label, instead of & on every loading page ([24d5c07](https://github.com/tamidi-root/agent-fleet-monorepo/commit/24d5c0773f57dad9161d084540ad385a23173418))
* **ui:** Lucide icons everywhere, a little larger in the side menu ([82e93cb](https://github.com/tamidi-root/agent-fleet-monorepo/commit/82e93cbd3b6455c637a55dc04482085976fcdf78))


### Bug Fixes

* **admin-web:** import RestrictedBadge on the tenants page ([c5a9cbf](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c5a9cbffaa010fe56a66b1b8cb5258d51b34a0e1))
* **admin-web:** publishing no longer deprecates older versions; status colors; adoption series colors ([d4b88d7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d4b88d7943a4e3643221223308c5a3a3306ee807))
* **admin-web:** skill page and hire forms tolerate a backend without available skills ([d32de00](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d32de004cd0ed970494f1e226eeea5045ad373e5))
* **admin-web:** system settings tolerate a backend without the newer settings ([4d2797a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/4d2797a0f2ca62fe57ff151967d61a2c509585e7))
* **console-web:** in Vietnamese, agents are employees ("nhân viên"), not "tác tí" or "agent" ([706c6fd](https://github.com/tamidi-root/agent-fleet-monorepo/commit/706c6fd9d890b779e241daa7ee48365e640cf94c))
* **ui:** text fields show focus as their own green border instead of a ring; search boxes fit their placeholder; Company profile and setup cards align ([27f2d28](https://github.com/tamidi-root/agent-fleet-monorepo/commit/27f2d28ac042c4ef5e5a7da657f66e3b21d0ef77))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from * to 0.1.0
    * ui bumped from * to 0.1.0
</details>

<details><summary>agent-runtime: 0.2.0</summary>

## [0.2.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/agent-runtime-v0.1.0...agent-runtime-v0.2.0) (2026-12-06)


### Features

* **agent-chat:** each agent is its own Slack and Lark app, pushed to the agent's computer ([85e90f0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/85e90f0f39f88e0f29f640ba01d07e62c4dd6b29))
* **agent-runtime:** a doubt about who someone is floats up the chain ([0913cae](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0913cae1da5ab278412bddc2f6d24cbcc2a74c7f))
* **agent-runtime:** a manager plans only clear code work, asks the giver where they can be reached, and stops at six work items ([34c800d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/34c800da5d5af3fe7a0002490ea453201a80da04))
* **agent-runtime:** a people map, verified only by the owner or the chain above, and nothing about a project to anyone unverified ([0d8e4f7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0d8e4f780f2814418a55f0e745b30ac27750ec22))
* **agent-runtime:** a recent-activity layer across channels, and memory entries that know who they came from ([47993c1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/47993c1fc38cf3cb1d6cd5e6e8d1ba7dd1eb5e08))
* **agent-runtime:** a review keeps only the general lesson in its feedback, never the feedback itself ([b5a602b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b5a602ba40e37eaa6915a6f048653213fa136764))
* **agent-runtime:** a task decides whether its runs need the browser, and a run logs what its standing prompt is made of ([a35d27d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a35d27dbad5073edc896269f5a599bf38ab8ea6c))
* **agent-runtime:** a work run gets only the skills its task needs ([b21006d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b21006d6cb8f35442d52b2af757bb174f3a7e5eb))
* **agent-runtime:** agents answer the owner's questions after a quick look, and take on work in a colleague's words ([8638ce1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8638ce199d124df8cdba706c7e6ac4fbb654e328))
* **agent-runtime:** agents know the company's projects and knowledge ([b036bd2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b036bd28bef317f4ef8a511ec4a8cdc563f7d378))
* **agent-runtime:** agents know who writes on Slack and take their photo and profile from the platform ([00e3e1b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/00e3e1b49837f1bfae50d11901478bce41450b5b))
* **agent-runtime:** agents post to Slack as themselves and sign in to Lark ([ff5a142](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ff5a142b3ece8986d09d9119ca457c50a74a7bf0))
* **agent-runtime:** agents write in Slack like members of the team ([3efecaf](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3efecafe41d7c49e8ee820e44416df61894c5a92))
* **agent-runtime:** AI providers are used in the company's order; one out of credit hands the call to the next, and platform tokens tag each call with its part ([6d014e3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6d014e35ab8fc9873017cf71d8f6f3108af9b4f9))
* **agent-runtime:** ask the owner for captcha help, with a Need attention item ([cfeb197](https://github.com/tamidi-root/agent-fleet-monorepo/commit/cfeb19756deea264a6e0ab18e3077997c032d3b5))
* **agent-runtime:** every agent has a terminal, a browser and its mailbox, and writes to the owner in its own words ([1f9a9ba](https://github.com/tamidi-root/agent-fleet-monorepo/commit/1f9a9bae62eb523e63c6df694190ff95d29181d3))
* **agent-runtime:** every message goes through one flow: proof, who is it, shared rules, triage into sessions, and one agent turn with tools scoped by who asks; tasks are planned in one call on the large model ([8bf7193](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8bf719330a886f21ad7c42a9bee874733b6c8adb))
* **agent-runtime:** full memory: relations, hybrid search, sources, restore, compaction and snapshots ([502b926](https://github.com/tamidi-root/agent-fleet-monorepo/commit/502b926012272fb3d798f3936f0d636d769cb25f))
* **agent-runtime:** Lark, Jira and Notion connectors; a shared credential reaches the server an agent runs ([d70d95b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d70d95bb906f31963b2f20c0cb122d99fce960f9))
* **agent-runtime:** memory keeps a pointer per task (feature, project, task id), never what the task did ([11dff78](https://github.com/tamidi-root/agent-fleet-monorepo/commit/11dff78eb51a9639e29f88bf197b5f9fc6b47259))
* **agent-runtime:** memory ontology with a profile per role ([55fffa0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/55fffa0603c35eae10a812140f2149070fe9efae))
* **agent-runtime:** meter every model call, cache stable prompts, and send each step only what it uses ([f8f2dbe](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f8f2dbecaafd33e5c2cb3bf8831ce252777aee11))
* **agent-runtime:** model calls go through one adapter, so a company can use LiteLLM or its provider's own API key ([bc750e4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/bc750e4f3388bff7d66814eca31815773e03360c))
* **agent-runtime:** one conversation per chat, and tasks run beside the chat ([783b584](https://github.com/tamidi-root/agent-fleet-monorepo/commit/783b58453ee9635c325aa9765c0e3f9e5c13adac))
* **agent-runtime:** open company skills through the key socket, retrying until readable ([91b8fde](https://github.com/tamidi-root/agent-fleet-monorepo/commit/91b8fde79fbc8fedb61408423deebaf246501650))
* **agent-runtime:** recurring jobs scheduled on the computer, and every poll backs off while it finds nothing ([637f69a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/637f69a4270598426632e9b589747d01e7c95c84))
* **agent-runtime:** say why a run ended, and keep a record of failed runs ([e54efd5](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e54efd50667d3213fdc3746a91315b62cce87beb))
* **agent-runtime:** the agent's terminal runs as its own user, with owner-approved installs ([a47ee27](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a47ee27689d13a97ee4ffc8cdf8533b2c0e2bb63))
* **agent-runtime:** the owner's messages reach a running task, and a reply waits for the owner to finish writing ([2af05a0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2af05a0aa54d308604365053e9067e36befc1959))
* **agent-runtime:** the owner's word on who someone is is the truth, and remembered ([d0b6bf3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d0b6bf32c6c6ae579d36dee5ba9b1e5b1512f0e6))
* **agent-runtime:** verified sender identity, self-knowledge and private memory ([b995cfe](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b995cfe898e69e9f9bac3ff16ba4368076da3880))
* agents connect to MCP servers themselves; publish the runtime image ([87bd6e8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/87bd6e883874b7d5c8ae13153732497f75fb39d8))
* agents have no email: no mailbox, no company email domain, no email channel ([b84b464](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b84b4641935b43e768e99a798a2914533ba6bf88))
* **agents:** agents keep their browser sign-ins and connect to Slack with their own token ([9f622d4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9f622d42b5ff2a725ea849882f2e4aea723bc1af))
* **agents:** agents leave the "I'm not a robot" box for the owner ([13aacf9](https://github.com/tamidi-root/agent-fleet-monorepo/commit/13aacf925812997c31c0f2cc464beef6e32aa45a))
* **agents:** agents sign in to their mailbox themselves and fetch emailed sign-in codes ([4de1536](https://github.com/tamidi-root/agent-fleet-monorepo/commit/4de1536ddd794f6f9e6756f0bbf9ef7d629b64ff))
* **agents:** the owner takes over an agent's browser to pass a captcha ([06a9a52](https://github.com/tamidi-root/agent-fleet-monorepo/commit/06a9a52fe705755855d8a2ffff71348300bf81e5))
* **backend:** monthly bills paid by bank transfer, restriction 7 days after an unpaid bill, Platform tokens usage per agent and part, admin markup and catalog, VAT e-invoices ([ce14231](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ce1423171569a28014e646916e8d1dc26b0466d1))
* **backend:** platform MCP tools for agents ([aa4b332](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aa4b33267be23a8be52e974484627267bffbe047))
* **billing:** own-key spend by part on the bill, reported by the agents ([52f2302](https://github.com/tamidi-root/agent-fleet-monorepo/commit/52f23023dd207de3b7975c610f52ff67e26e900b))
* **browser:** the owner picks the hand-over's picture quality and can hear the page ([8bab8f2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8bab8f2e5f58cc877d6b189cd8a9e1005d8061d7))
* connectors, computers page and OpenHands inner loop ([86e4b90](https://github.com/tamidi-root/agent-fleet-monorepo/commit/86e4b90ef459f6004b1e86304b246ea09a1f4b60))
* **connectors:** Slack app template, Slack's MCP server, no secretary rollout ([6339668](https://github.com/tamidi-root/agent-fleet-monorepo/commit/633966809832be05d410fec7166d2d71d7805995))
* **connectors:** Slack messages reach agents over the company app's Socket Mode ([2e8fdbc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2e8fdbc1405062c008e3578acbf880c0fe42adbf))
* console chat with agents, and a first agent runtime ([b839fef](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b839fef71039956201a0c9f6d590789768a136a8))
* **console-web:** show the agent's runtime version and build in the computer card ([2dc4d27](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2dc4d271efede82f6f40080b7ce6e0a1de0b7ed4))
* **fleet-host:** watch Slack and Lark per machine for its agents ([5133b16](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5133b1696c5d8987e3a26a6942d436d7d118ab0f))
* **projects:** agents on several projects, with each project's matters kept to it ([d98ad37](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d98ad37a987d10a0b9d5f17c8dffd00dde97bb51))
* **skills:** workplace messaging v2: a chat outside the team hears a short status about its own project ([36c6cd5](https://github.com/tamidi-root/agent-fleet-monorepo/commit/36c6cd5e6782e335d85e1620df9acdaf66d7f58e))
* task loop with levels, hand-ins and reviews at every level ([25644a1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/25644a1cefb387def6052812f60c94f3d0be61f2))
* **tasks:** review in the chat, a five-column board, and feature tags ([10701e3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/10701e3015803052efb7c51b12299c88168dda9e))
* the product is called Agent Team ([923b774](https://github.com/tamidi-root/agent-fleet-monorepo/commit/923b774788ddc9393bcf498ef74972b36c47fc65))


### Bug Fixes

* **agent-runtime:** a connector's refusal reaches the agent in the server's words, and a pasted token goes as Bearer ([b37c160](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b37c16025fbb3746ca514d196c2e105dc03a9092))
* **agent-runtime:** a hand-over's picture fits the socket's 32 KB frames ([5330d0a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5330d0af0c328278a427506049a6ea46043868af))
* **agent-runtime:** a message the small model can't classify is classified by the reply model ([efb35cf](https://github.com/tamidi-root/agent-fleet-monorepo/commit/efb35cf0542c84ba7a95b129a6aacd4774468780))
* **agent-runtime:** a token the owner pastes in the chat is kept in the secret store ([af93617](https://github.com/tamidi-root/agent-fleet-monorepo/commit/af93617a4fb1910acb8a5e157f940534b9ab87af))
* **agent-runtime:** agents answer each other in direct conversations, at most 6 times an hour until a person writes there ([463d6f2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/463d6f2ef246a132a3f0d36bff428cdd41769fc5))
* **agent-runtime:** attach the browser's latest screenshot to ask_owner ([b8bf628](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b8bf62894502432df8211aaf137de80aa77ba7e0))
* **agent-runtime:** bound connector checks with a hard deadline ([0277b95](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0277b953f7bd5bb259846bf92870479a6ed7fa23))
* **agent-runtime:** connect_connector gets the agent's token, not "[secret]" ([6a22faf](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6a22faf54d520536b8499f97439f69ea97caef83))
* **agent-runtime:** drop thinking blocks the condenser cut off from their conversation ([ec42cc2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ec42cc2d7fcd4ea062e8bfc29db224468eba4caf))
* **agent-runtime:** enforce a run's spending cap at our own prices ([bb1412c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/bb1412c8769456d6472a5803854eeb8b70070c8b))
* **agent-runtime:** every task failed importing ConversationErrorEvent ([3846cca](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3846cca08f139ed6b00703ed1689d4c5e2622c25))
* **agent-runtime:** file an order under its own project, or none ([d3e30c2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d3e30c2a33f2ec62973dbed5d1efbc7f84832c69))
* **agent-runtime:** keep the browser when a run's tools are filtered ([8b30548](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8b30548d85633e150683b4c41a4f86b1d82d710a))
* **agent-runtime:** knowledge_write's kind parameter breaks every task ([7df4846](https://github.com/tamidi-root/agent-fleet-monorepo/commit/7df4846f7bdea16ae8e77ce7f649b43a5df00cb3))
* **agent-runtime:** never choose an AI provider without models; a rate-limited key hands calls to the next provider for 5 minutes ([9726b2d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9726b2d9bbd7f165ef136468d1340f85c20635a0))
* **agent-runtime:** no answer goes out cut off ([03b1e2d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/03b1e2d43e252dd5042a0980c7b55e36fc930543))
* **agent-runtime:** the agent's browser introduces itself as Chrome, not HeadlessChrome ([2ce2349](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2ce2349b36f2d8413e3e57e04679638e83a8bf67))
* **agent-runtime:** the owner's chat reaches only work from it, and a chat's conversation stays in its project ([1327637](https://github.com/tamidi-root/agent-fleet-monorepo/commit/13276371af1e7d2cd11a8e971ba864edd99df7b5))
* **agent-runtime:** the owner's console chat is answered beside a running task, and their quick questions in Slack and Lark are looked into, not taken on as tasks ([0986118](https://github.com/tamidi-root/agent-fleet-monorepo/commit/098611823951c52ff945c2e4efd463f90eb8b095))
* **agent-runtime:** the team's reviews stay out of the requester's chat, and a failed integration isn't handed out again ([5bcac2c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5bcac2c08e17bb419a4fef2763c7af2c9ab0e5a9))
* **connectors:** agents write in Lark with lark_post, and never look for a Lark group in Slack ([d6af077](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d6af077ab3ca9e0f7fb1ff557da7981b39ec3d47))
* **connectors:** Lark sign-in asks for the app's scopes, and says its redirect ([c7657ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c7657cea5665551e6b9bb74dd90953fed4caeb93))
</details>

<details><summary>backend: 0.2.0</summary>

## [0.2.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/backend-v0.1.0...backend-v0.2.0) (2026-12-06)


###   BREAKING CHANGES

* fleet-host register needs --tenant-key; AI provider keys and mailbox passwords are sent as sealed envelopes, no longer as plain values.
* project goals, knowledge items and channel configurations are envelopes in the API and the database; plain values are removed by the migration.
* ProjectChannelType is now ChannelProvider; a channel's type, space, target, branch, azureProject and option flags move into channelConfiguration. Existing channels are not migrated.

### Features

* **admin-web:** billing setup: payout account linked with SePay, e-invoice provider account ([986a2e2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/986a2e292fac4908a39e9e6602b6980ebf4206cd))
* **admin-web:** role defaults are edited with a dropdown per cell ([7b12860](https://github.com/tamidi-root/agent-fleet-monorepo/commit/7b12860d890f68d8ae00b3ef63691c424fa43126))
* **admin-web:** role skills can be available (offered, not pre-selected) ([af13d63](https://github.com/tamidi-root/agent-fleet-monorepo/commit/af13d63618d2f40add9042d17959fd5fa79b8b04))
* **admin-web:** system settings as Limits, Pricing and Billing tabs; quote currency and ratio ([aea4043](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aea40430a8e6a83974ed4fcc492f4126f626539e))
* **admin:** Billing page with bills across tenants, bill breakdown and a payment log ([75766be](https://github.com/tamidi-root/agent-fleet-monorepo/commit/75766be1cbe0886f9b13edb4912f36f909d77b97))
* **admin:** restriction and bills on the tenant page, mark a bill paid by hand ([d516895](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d516895411f4a5a52af159f533f047fe3f502031))
* agent keys made in the owner's browser; no pairing code ([d02c0ec](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d02c0ec810ace81127eb6791c86807806ab13253))
* agent keys, key sync and secret cards ([0a1fc66](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0a1fc660770d9935263e109b9251a1bc813df6cb))
* agent loop on the platform: tasks, relay and per-agent inboxes ([c7297c4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c7297c47a5a6cd1f93d8a18b4bade22b95032d4f))
* agent memory handed over to a new computer's key, and View memory as a graph ([37c51ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/37c51ce761bdafbb901f756bc4a22f9f1af74432))
* **agent-chat:** each agent is its own Slack and Lark app, pushed to the agent's computer ([85e90f0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/85e90f0f39f88e0f29f640ba01d07e62c4dd6b29))
* **agent-runtime:** a manager plans only clear code work, asks the giver where they can be reached, and stops at six work items ([34c800d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/34c800da5d5af3fe7a0002490ea453201a80da04))
* **agent-runtime:** a people map, verified only by the owner or the chain above, and nothing about a project to anyone unverified ([0d8e4f7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0d8e4f780f2814418a55f0e745b30ac27750ec22))
* **agent-runtime:** agents know who writes on Slack and take their photo and profile from the platform ([00e3e1b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/00e3e1b49837f1bfae50d11901478bce41450b5b))
* **agent-runtime:** agents write in Slack like members of the team ([3efecaf](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3efecafe41d7c49e8ee820e44416df61894c5a92))
* **agent-runtime:** AI providers are used in the company's order; one out of credit hands the call to the next, and platform tokens tag each call with its part ([6d014e3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6d014e35ab8fc9873017cf71d8f6f3108af9b4f9))
* **agent-runtime:** ask the owner for captcha help, with a Need attention item ([cfeb197](https://github.com/tamidi-root/agent-fleet-monorepo/commit/cfeb19756deea264a6e0ab18e3077997c032d3b5))
* **agent-runtime:** every agent has a terminal, a browser and its mailbox, and writes to the owner in its own words ([1f9a9ba](https://github.com/tamidi-root/agent-fleet-monorepo/commit/1f9a9bae62eb523e63c6df694190ff95d29181d3))
* **agent-runtime:** Lark, Jira and Notion connectors; a shared credential reaches the server an agent runs ([d70d95b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d70d95bb906f31963b2f20c0cb122d99fce960f9))
* **agent-runtime:** the agent's terminal runs as its own user, with owner-approved installs ([a47ee27](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a47ee27689d13a97ee4ffc8cdf8533b2c0e2bb63))
* agents connect to MCP servers themselves; publish the runtime image ([87bd6e8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/87bd6e883874b7d5c8ae13153732497f75fb39d8))
* agents have no email: no mailbox, no company email domain, no email channel ([b84b464](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b84b4641935b43e768e99a798a2914533ba6bf88))
* agents' pictures and skill counts on project screens ([589b360](https://github.com/tamidi-root/agent-fleet-monorepo/commit/589b360c2663956feda494e4d1e77c2a970d4723))
* **agents:** agents keep their browser sign-ins and connect to Slack with their own token ([9f622d4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9f622d42b5ff2a725ea849882f2e4aea723bc1af))
* **agents:** agents leave the "I'm not a robot" box for the owner ([13aacf9](https://github.com/tamidi-root/agent-fleet-monorepo/commit/13aacf925812997c31c0f2cc464beef6e32aa45a))
* **agents:** agents sign in to their mailbox themselves and fetch emailed sign-in codes ([4de1536](https://github.com/tamidi-root/agent-fleet-monorepo/commit/4de1536ddd794f6f9e6756f0bbf9ef7d629b64ff))
* **agents:** the owner takes over an agent's browser to pass a captcha ([06a9a52](https://github.com/tamidi-root/agent-fleet-monorepo/commit/06a9a52fe705755855d8a2ffff71348300bf81e5))
* **backend:** a task records who gave it and the email thread it came from, the giver reviews it, and agents read a thread's newer messages ([1f5544a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/1f5544a13d9accf8225390eedfd3a954bc09ad00))
* **backend:** agent jobs are stored on the platform and run on the agent's computer; platform crons run every 10 minutes at most ([5745057](https://github.com/tamidi-root/agent-fleet-monorepo/commit/574505701f8ffa549225af0116f5e3bacf882e8c))
* **backend:** ClaireJS backend with Google sign-in, companies, team, projects and platform admin ([ddd30c9](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ddd30c97c0f3fef362a7152ab3885b36da80a7ff))
* **backend:** inject GitHub Actions secrets into the environment config at build ([c41391d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c41391dba42d3a6a22021ccbb606c26519ae41a8))
* **backend:** live events for the console over the WebSocket API ([295374e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/295374eba11d2e570cda68fd82092f980a2ecb32))
* **backend:** migrations run in a migrator Lambda before the API is deployed ([26a91a0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/26a91a064760cd61b21c7c2697319a6ca6640891))
* **backend:** monthly bills paid by bank transfer, restriction 7 days after an unpaid bill, Platform tokens usage per agent and part, admin markup and catalog, VAT e-invoices ([ce14231](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ce1423171569a28014e646916e8d1dc26b0466d1))
* **backend:** one company per person, data-driven role skills, avatar uploads and faster requests ([af17d6c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/af17d6c49f42b9a1cd6a3cfa19796bfa309f928e))
* **backend:** owner identity tool and trust skills for agents ([9373aea](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9373aea664743930deb6b086d72a78e70ad48406))
* **backend:** platform MCP tools for agents ([aa4b332](https://github.com/tamidi-root/agent-fleet-monorepo/commit/aa4b33267be23a8be52e974484627267bffbe047))
* **backend:** platform tokens: companies and agents on the platform LiteLLM, provider order of use, and mana bought by bank transfer ([829e299](https://github.com/tamidi-root/agent-fleet-monorepo/commit/829e299a39a72108c96c85c9a1daa032cf7d5d7f))
* **backend:** the platform LiteLLM's URL comes from the GitHub variable LITELLM_URL of each environment ([753ee65](https://github.com/tamidi-root/agent-fleet-monorepo/commit/753ee6540f14d7d7b2691d77f2f1123298c8be08))
* **backend:** who may give agents which tasks ([7b3ff69](https://github.com/tamidi-root/agent-fleet-monorepo/commit/7b3ff69dcc6deb1c1c761221d550293d32c3da09))
* **billing:** a refresh button on the Mana left card reads the company's spend now and saves the balance ([3044335](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3044335cc6fecdff69c5238dda290be980f66b6b))
* **billing:** own-key spend by part on the bill, reported by the agents ([52f2302](https://github.com/tamidi-root/agent-fleet-monorepo/commit/52f23023dd207de3b7975c610f52ff67e26e900b))
* **browser:** the owner picks the hand-over's picture quality and can hear the page ([8bab8f2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/8bab8f2e5f58cc877d6b189cd8a9e1005d8061d7))
* company encryption key and encrypted project content ([94c7743](https://github.com/tamidi-root/agent-fleet-monorepo/commit/94c774395e01e9b9fae6298dfb77859c34fa2186))
* company knowledge, and the secretary reads every project ([237d3ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/237d3ceaf1db4b44eb73c2413a1cf311c948db10))
* company-owned skills ([df9c75f](https://github.com/tamidi-root/agent-fleet-monorepo/commit/df9c75f2eaa4cd0cc34a450b31705b537da2365f))
* connectors, computers page and OpenHands inner loop ([86e4b90](https://github.com/tamidi-root/agent-fleet-monorepo/commit/86e4b90ef459f6004b1e86304b246ea09a1f4b60))
* **connectors:** Slack app template, Slack's MCP server, no secretary rollout ([6339668](https://github.com/tamidi-root/agent-fleet-monorepo/commit/633966809832be05d410fec7166d2d71d7805995))
* **connectors:** Slack messages reach agents over the company app's Socket Mode ([2e8fdbc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2e8fdbc1405062c008e3578acbf880c0fe42adbf))
* console chat with agents, and a first agent runtime ([b839fef](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b839fef71039956201a0c9f6d590789768a136a8))
* **console-web:** AI providers in order of use with drag and drop, Platform tokens with mana left, Buy mana by bank transfer, and mana on the company page ([348b24e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/348b24e49c5575135e56b07f392285d957e9bff1))
* **console-web:** computer picker and confirmations in modals; one computer per agent, no moving ([3fe0931](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3fe09310d2db86d714ce871be7499f66a14a4004))
* **console-web:** dismiss a finished memory move's notice, kept on the server; drop the access line from the Memory tab ([f74d60e](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f74d60e3c1f251f6f1fb2aa4701ad249369f513f))
* **console-web:** show the agent's runtime version and build in the computer card ([2dc4d27](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2dc4d271efede82f6f40080b7ce6e0a1de0b7ed4))
* **console-web:** the agent chat loads 20 messages at a time, older ones as it is scrolled up ([b6eaa2a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b6eaa2adc1545c5ebf04ea5da6095e5297413498))
* **console:** a task board on the project page ([511437d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/511437d9611d3c0522eacf4043b597d548acdaf5))
* delete, deactivate and reactivate agents; bill members by active day; simpler team list ([79ac198](https://github.com/tamidi-root/agent-fleet-monorepo/commit/79ac198b81523e60aa5250444e95e738d6ca5c4a))
* **fleet-host:** computer registration, removal and signed releases for Linux, macOS and Windows ([c5bfdbe](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c5bfdbe2f98f2b5125c1cb67e347aef5c2b4db6c))
* **fleet-host:** watch Slack and Lark per machine for its agents ([5133b16](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5133b1696c5d8987e3a26a6942d436d7d118ab0f))
* memory settings per agent: the company's setting is the default for agents set up from now on ([82902fb](https://github.com/tamidi-root/agent-fleet-monorepo/commit/82902fb40237109903f7749ff47c571ee3a96fc4))
* memory settings: platform or own AWS storage, per-agent access, embedding source ([29202ba](https://github.com/tamidi-root/agent-fleet-monorepo/commit/29202ba53676551653850f750c89b719002057cb))
* **projects:** agents on several projects, with each project's matters kept to it ([d98ad37](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d98ad37a987d10a0b9d5f17c8dffd00dde97bb51))
* required skills reach existing agents; publishing a required skill is a platform hotfix ([e32389d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e32389d9bc2d424d176531cdf10790b94d8ba0dc))
* **skills:** workplace messaging v2: a chat outside the team hears a short status about its own project ([36c6cd5](https://github.com/tamidi-root/agent-fleet-monorepo/commit/36c6cd5e6782e335d85e1620df9acdaf66d7f58e))
* switch memory storage between platform storage and your own AWS S3; connect AWS only through the console link ([78078cc](https://github.com/tamidi-root/agent-fleet-monorepo/commit/78078ccb661b340f5675715177d511f59bba98c6))
* task loop with levels, hand-ins and reviews at every level ([25644a1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/25644a1cefb387def6052812f60c94f3d0be61f2))
* **tasks:** review in the chat, a five-column board, and feature tags ([10701e3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/10701e3015803052efb7c51b12299c88168dda9e))
* the product is called Agent Team ([923b774](https://github.com/tamidi-root/agent-fleet-monorepo/commit/923b774788ddc9393bcf498ef74972b36c47fc65))


### Bug Fixes

* **admin-web:** publishing no longer deprecates older versions; status colors; adoption series colors ([d4b88d7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d4b88d7943a4e3643221223308c5a3a3306ee807))
* **backend:** agents see the owner's answers to ask_owner, and the attention badge counts ([98d1b39](https://github.com/tamidi-root/agent-fleet-monorepo/commit/98d1b3933c3f18feec05dae927b29d496b12f55e))
* **backend:** an inbox pointer received before its item is committed is retried, not dropped ([c26fc60](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c26fc609450769823946b3b84fed47f1ebe6987a))
* **backend:** inbox items are never lost: an outbox per recipient, pointers after the commit, redelivery by the sweeper ([fca1c3d](https://github.com/tamidi-root/agent-fleet-monorepo/commit/fca1c3d75c279b735c29bc399482f5d9783cdb35))
* **backend:** memory moves name the agent as what the activity is about, not as who acted ([21638e5](https://github.com/tamidi-root/agent-fleet-monorepo/commit/21638e52b959fa9eea309ba91f5c146b5972e1b6))
* **backend:** owner-help v2: the agent ticks "I'm not a robot" itself and sends the challenge first ([91267cd](https://github.com/tamidi-root/agent-fleet-monorepo/commit/91267cd2385547246f35cef02f7d542607a6d594))
* **backend:** send the owner's replies to ask_owner as a list ([9fc3cd1](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9fc3cd12824a7f7f3116c00d9e45592c41726394))
* **backend:** the overdue banner names the bill that caused the restriction, not one due by now ([6ff0d46](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6ff0d460d8f33d6b67331c602cb1c0bf83109580))
* **e2e:** bring the specs up to date; deleting an agent works without Platform tokens ([f414444](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f41444476d95744fad4dc3098c7b3518264d8fbe))


### Code Refactoring

* project channels store a provider (channelType) and one channelConfiguration object, read by switching on the provider ([b7c86b2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b7c86b2bfb9b482566e4140641b33580e58048bc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from * to 0.1.0
</details>

<details><summary>common: 0.1.0</summary>

## [0.1.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/common-v0.0.1...common-v0.1.0) (2026-12-06)


###   BREAKING CHANGES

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
</details>

<details><summary>console-web: 0.2.0</summary>

## [0.2.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/console-web-v0.1.0...console-web-v0.2.0) (2026-12-06)


###   BREAKING CHANGES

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
* **console:** Vietnamese tagline reads "Dành cho nhà khßi nghiÇp Ùc l­p" ([a33cd61](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a33cd613cbbd491c3249f9970c28ba5f8b090174))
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
* **ui:** a shared loading animation, 0s and 1s flowing down with a Loading& label, instead of & on every loading page ([24d5c07](https://github.com/tamidi-root/agent-fleet-monorepo/commit/24d5c0773f57dad9161d084540ad385a23173418))
* **ui:** Lucide icons everywhere, a little larger in the side menu ([82e93cb](https://github.com/tamidi-root/agent-fleet-monorepo/commit/82e93cbd3b6455c637a55dc04482085976fcdf78))


### Bug Fixes

* **admin-web:** skill page and hire forms tolerate a backend without available skills ([d32de00](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d32de004cd0ed970494f1e226eeea5045ad373e5))
* **connectors:** Lark sign-in asks for the app's scopes, and says its redirect ([c7657ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c7657cea5665551e6b9bb74dd90953fed4caeb93))
* **console-web:** align the key confirm and chat composer controls ([9eed10a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9eed10a199a98cd4d1affe5a6fc5a6546301e140))
* **console-web:** computers table fits without scrolling; real RAM usage on macOS ([3a45c4c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3a45c4cee936bb4d2ecb9f8cdd1e4f0fa7a5082d))
* **console-web:** in Vietnamese, agents are employees ("nhân viên"), not "tác tí" or "agent" ([706c6fd](https://github.com/tamidi-root/agent-fleet-monorepo/commit/706c6fd9d890b779e241daa7ee48365e640cf94c))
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
* **console:** Vietnamese key setup text says "b£n ã mã hóa" ([2423a16](https://github.com/tamidi-root/agent-fleet-monorepo/commit/2423a161fe4d5a33c66003e2b673b8f224f5bbc0))
* **console:** wrap long chat messages, and agents' pictures in activities ([1f9ea1b](https://github.com/tamidi-root/agent-fleet-monorepo/commit/1f9ea1b1cf0bb4451c31aa9e4a84eb32fcd7769c))
* **ui:** text fields show focus as their own green border instead of a ring; search boxes fit their placeholder; Company profile and setup cards align ([27f2d28](https://github.com/tamidi-root/agent-fleet-monorepo/commit/27f2d28ac042c4ef5e5a7da657f66e3b21d0ef77))


### Code Refactoring

* project channels store a provider (channelType) and one channelConfiguration object, read by switching on the provider ([b7c86b2](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b7c86b2bfb9b482566e4140641b33580e58048bc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from * to 0.1.0
    * ui bumped from * to 0.1.0
</details>

<details><summary>fleet-host: 0.2.0</summary>

## [0.2.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/fleet-host-v0.1.0...fleet-host-v0.2.0) (2026-12-06)


###   BREAKING CHANGES

* fleet-host register needs --tenant-key; AI provider keys and mailbox passwords are sent as sealed envelopes, no longer as plain values.

### Features

* agent keys made in the owner's browser; no pairing code ([d02c0ec](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d02c0ec810ace81127eb6791c86807806ab13253))
* agent keys, key sync and secret cards ([0a1fc66](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0a1fc660770d9935263e109b9251a1bc813df6cb))
* **agent-chat:** each agent is its own Slack and Lark app, pushed to the agent's computer ([85e90f0](https://github.com/tamidi-root/agent-fleet-monorepo/commit/85e90f0f39f88e0f29f640ba01d07e62c4dd6b29))
* **agent-runtime:** the agent's terminal runs as its own user, with owner-approved installs ([a47ee27](https://github.com/tamidi-root/agent-fleet-monorepo/commit/a47ee27689d13a97ee4ffc8cdf8533b2c0e2bb63))
* agents connect to MCP servers themselves; publish the runtime image ([87bd6e8](https://github.com/tamidi-root/agent-fleet-monorepo/commit/87bd6e883874b7d5c8ae13153732497f75fb39d8))
* agents have no email: no mailbox, no company email domain, no email channel ([b84b464](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b84b4641935b43e768e99a798a2914533ba6bf88))
* confirm agent keys with a pairing code from the computer ([0a9b227](https://github.com/tamidi-root/agent-fleet-monorepo/commit/0a9b2272f781c0912940da8a31e5f8f01d1d31f6))
* connectors, computers page and OpenHands inner loop ([86e4b90](https://github.com/tamidi-root/agent-fleet-monorepo/commit/86e4b90ef459f6004b1e86304b246ea09a1f4b60))
* console chat with agents, and a first agent runtime ([b839fef](https://github.com/tamidi-root/agent-fleet-monorepo/commit/b839fef71039956201a0c9f6d590789768a136a8))
* **fleet-host:** computer registration, removal and signed releases for Linux, macOS and Windows ([c5bfdbe](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c5bfdbe2f98f2b5125c1cb67e347aef5c2b4db6c))
* **fleet-host:** email is a chat channel, and every channel is an adapter in one registry ([29c5845](https://github.com/tamidi-root/agent-fleet-monorepo/commit/29c58451a80ddc753e6677c3c3790a3fad20db7e))
* **fleet-host:** remove old runtime images no container uses ([62fe6c3](https://github.com/tamidi-root/agent-fleet-monorepo/commit/62fe6c365c4147a89f7eb02388318dab3f030b3e))
* **fleet-host:** update itself to the latest release ([f2cea0a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/f2cea0aea56b2613d478a098e38388970e44eba9))
* **fleet-host:** watch Slack and Lark per machine for its agents ([5133b16](https://github.com/tamidi-root/agent-fleet-monorepo/commit/5133b1696c5d8987e3a26a6942d436d7d118ab0f))


### Bug Fixes

* **console-web:** computers table fits without scrolling; real RAM usage on macOS ([3a45c4c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3a45c4cee936bb4d2ecb9f8cdd1e4f0fa7a5082d))
* **fleet-host:** another agent's direct message on Slack or Lark reaches the agent without a mention ([51d4aa4](https://github.com/tamidi-root/agent-fleet-monorepo/commit/51d4aa44876e273bb06553b92b388d8d8a52183d))
* **fleet-host:** status shows one state per computer (cleaning up while a removed computer cleans up), not the service state and the removal together ([cea78a7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/cea78a76e0b9ef4600021b755d99df03edd156cc))
* **fleet-host:** the Lark chat watch reads the agent's direct chats too, not only groups ([ce26add](https://github.com/tamidi-root/agent-fleet-monorepo/commit/ce26addd6c761fd6874b0d3ac4f57e68ddc6b40d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * common bumped from * to 0.1.0
</details>

<details><summary>ui: 0.1.0</summary>

## [0.1.0](https://github.com/tamidi-root/agent-fleet-monorepo/compare/ui-v0.0.1...ui-v0.1.0) (2026-12-06)


### Features

* **agent-runtime:** ask the owner for captcha help, with a Need attention item ([cfeb197](https://github.com/tamidi-root/agent-fleet-monorepo/commit/cfeb19756deea264a6e0ab18e3077997c032d3b5))
* **billing:** a refresh button on the Mana left card reads the company's spend now and saves the balance ([3044335](https://github.com/tamidi-root/agent-fleet-monorepo/commit/3044335cc6fecdff69c5238dda290be980f66b6b))
* company knowledge, and the secretary reads every project ([237d3ce](https://github.com/tamidi-root/agent-fleet-monorepo/commit/237d3ceaf1db4b44eb73c2413a1cf311c948db10))
* connectors, computers page and OpenHands inner loop ([86e4b90](https://github.com/tamidi-root/agent-fleet-monorepo/commit/86e4b90ef459f6004b1e86304b246ea09a1f4b60))
* **console-web:** Billing menu with monthly bills, bill detail with mana per agent and part, Pay by bank transfer, overdue banner; admin Platform tokens tab ([e25d766](https://github.com/tamidi-root/agent-fleet-monorepo/commit/e25d766f307a965511c6345c54d017e54b99765c))
* **console-web:** company console from the design canvas ([9a4f458](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9a4f4588e2ce7c47a8db268e8152c7534e2e59e3))
* **console-web:** straight to the company after sign-in, avatars, inline editing without layout jumps ([d3e1852](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d3e1852d442e893654900f40e437c25fbe92552d))
* **console:** stronger encryption promise on the key setup step, with a shield icon and a keep-it-safe warning ([c0da129](https://github.com/tamidi-root/agent-fleet-monorepo/commit/c0da12924e7714538d773e98a68e829216f2fec4))
* the product is called Agent Team ([923b774](https://github.com/tamidi-root/agent-fleet-monorepo/commit/923b774788ddc9393bcf498ef74972b36c47fc65))
* **ui:** a shared loading animation, 0s and 1s flowing down with a Loading& label, instead of & on every loading page ([24d5c07](https://github.com/tamidi-root/agent-fleet-monorepo/commit/24d5c0773f57dad9161d084540ad385a23173418))
* **ui:** Lucide icons everywhere, a little larger in the side menu ([82e93cb](https://github.com/tamidi-root/agent-fleet-monorepo/commit/82e93cbd3b6455c637a55dc04482085976fcdf78))


### Bug Fixes

* **admin-web:** publishing no longer deprecates older versions; status colors; adoption series colors ([d4b88d7](https://github.com/tamidi-root/agent-fleet-monorepo/commit/d4b88d7943a4e3643221223308c5a3a3306ee807))
* **console-web:** align the key confirm and chat composer controls ([9eed10a](https://github.com/tamidi-root/agent-fleet-monorepo/commit/9eed10a199a98cd4d1affe5a6fc5a6546301e140))
* **ui:** dropdowns get an inset chevron instead of the browser arrow against the border ([6b79561](https://github.com/tamidi-root/agent-fleet-monorepo/commit/6b7956198d60731d62b25d9df5ff003bb6d8fbdf))
* **ui:** light theme primary buttons are a deeper green with white text ([7ba0c1c](https://github.com/tamidi-root/agent-fleet-monorepo/commit/7ba0c1c9d80db4b6eddda6cf18b283cea1b56443))
* **ui:** text fields show focus as their own green border instead of a ring; search boxes fit their placeholder; Company profile and setup cards align ([27f2d28](https://github.com/tamidi-root/agent-fleet-monorepo/commit/27f2d28ac042c4ef5e5a7da657f66e3b21d0ef77))
</details>

---
This PR was generated with [Release Please](https://github.com/googleapis/release-please). See [documentation](https://github.com/googleapis/release-please#release-please).