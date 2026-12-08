# Computers — Registration, Removal and Lifecycle

*Status: phase 1 implemented, 29 Nov 2026 (registration, run, removal, release). Give / take back laptops: §12.*
*Extends §6 of `ai-agent-fleet-design.md` (runtime). Give / take back laptop commands are a later phase (§12).*
*Revision 2 (29 Nov 2026): open decisions closed (§13); `fleet-host` served from `get.agents.tamidi.com` as a signed single binary, no npm (§6a); WSS authentication by computer key (§8a).*
*Revision 3 (29 Nov 2026, implementation): Linux, macOS and Windows (`install.ps1`, launchd, Task Scheduler); releases signed with ECDSA P-256 and checked with `openssl` / .NET instead of minisign; archives (`.gz` / `.zip`); cleanup runs in the service process; service-manager preflight before the token is used; the sweeper is a Claire job; the installer is `www/get` in the platform bucket.*

---

## 1. Terms

| Term | Meaning |
|---|---|
| **Physical machine** | A PC, VM or cloud server owned by the tenant. |
| **Computer** | One `fleet-host` registration, run by one service: systemd `fleet-host@<name>` (Linux), launchd `com.tamidi.fleet-host.<name>` (macOS), Task Scheduler `\fleet-host\<name>` (Windows). Abstract: one physical machine can hold several computers. |
| **Laptop** | The agent's container + volume, created on a computer at **Give computer**. Not part of registration. |
| **Agent runtime** | The agent loop inside the laptop. |

Rules:
- **One agent per computer.** No slots, no per-agent size.
- Each computer **reports the whole machine's capacity**. Several computers on one PC share it like programs do; no split. That is the tenant's choice.
- The **computer name** is how the tenant knows which physical machine it is. The platform stores no machine fingerprint.
- **Registration does not involve Docker.** It only establishes the computer's identity and reports facts and capabilities.

---

## 2. Why `fleet-host`

The platform runs in AWS (Lambda); computers sit on tenant machines, usually behind NAT with no inbound access. `fleet-host` is the trusted piece on the machine:

| Job | Why it runs on the machine |
|---|---|
| Computer identity | Holds the computer's private key |
| Outbound connection | No open ports, port forwards or VPN on the tenant side |
| Heartbeat + facts | Online/offline, CPU/RAM/disk, capabilities, version |
| Laptop lifecycle (later phase) | Provision, checkpoint, wipe, restart, wake, even when the laptop is broken or uncooperative |
| Reconcile desired vs actual | After being offline, apply what changed (e.g. a removal) |

Why not simpler alternatives:
- **Platform SSHes in:** needs inbound ports and gives the platform full control of tenant machines, which breaks the boundary in §14a. `fleet-host` accepts only a **fixed, short command vocabulary**; no remote shell or arbitrary exec.
- **Laptop manages itself:** the agent reads untrusted content and must not control its own lifecycle or credentials.
- **Owner runs `docker run` by hand:** no Give / Take back from the console, no restarts, no wipes.

`fleet-host` is one program with two faces:
- **CLI** the owner runs a few times: `register`, `status`, `unregister`, `cleanup`, `--version`.
- **Background service** `fleet-host run <name>`, one per computer (systemd on Linux, launchd on macOS, Task Scheduler on Windows), that does the real work. It runs as root / SYSTEM and restarts after a crash, not after a clean exit.

### Who reports what
```
physical PC
 └─ fleet-host@home-server-1   ← the computer
     └─ laptop (container)     ← created at Give computer, runs the agent
```

| Status | Reported by | Channel |
|---|---|---|
| Computer: online/offline, CPU/RAM/disk, capabilities, version | `fleet-host@<name>` | Directly to the platform, authenticated by the computer key |
| Laptop: creating / running / stopped / wiped | `fleet-host@<name>` | Same |
| Agent: working, sleeping, task, heartbeat | Agent runtime inside the laptop | Directly to the platform with its own laptop token + lease epoch (later phase) |

---

## 3. Statuses

```
INVITED ──register──▶ ONLINE ⇄ OFFLINE ──Remove──▶ REMOVED ──machine ACK──▶ DELETED
   │                                                                │
   └── cancelled / expired ─────────────────────────────▶ DELETED   └── Forget ──▶ DELETED
```

| Status | Meaning | Visible to tenant | Billed |
|---|---|---|---|
| `INVITED` | Created by Add computer; token not used yet | Yes: "Waiting for registration · expires in 23h" | No |
| `ONLINE` | Heartbeat within the last 90 s | Yes | Yes |
| `OFFLINE` | No heartbeat for 90 s | Yes | Yes |
| `REMOVED` | Removed by the owner; machine has not confirmed cleanup yet | Yes: "Removed · waiting for the machine to clean up · last seen …" | No (stops at `removedAt`) |
| `DELETED` | Final. Machine ACKed cleanup, or cancelled / expired / forgotten | **No** | No |

`DELETED` carries an `endReason`: `CANCELLED`, `EXPIRED`, `REMOVED`, `FORGOTTEN`.

---

## 4. Add computer (console)

**Settings → Computers → Add computer** opens a two-step dialog.

**Step 1: name**
```
Add a computer

Name   [ home-server-1        ]
       Lowercase letters, digits and hyphens. Use it to tell which machine this is.

                                              [Cancel]  [Continue]
```
- Format checked in the browser: `^[a-z0-9]([a-z0-9-]{0,24}[a-z0-9])?$` (max 26 chars). The name becomes the service name and the state directory and, in the later phase, the OS user `fleet-<name>` (Linux limit 32). `fleet-host` refuses any other name, so it can't reach other paths.
- Uniqueness checked by the server on Continue (`COMPUTER_NAME_TAKEN`).

**Continue** creates the `INVITED` computer record together with its registration token. The unique index on the name makes the check atomic.

**Step 2: commands (shown once), per OS** (tabs, opening on the visitor's OS)
```
Register "home-server-1"            [macOS / Linux]  [Windows]

1. Install fleet-host (once per machine)
   curl -fsSL https://get.agents.tamidi.com/install.sh | sudo sh        [Copy]

2. Register this computer
   sudo fleet-host register --token flreg_7c…a91c                      [Copy]

Run in a terminal on the machine. The token works once and expires in 24 hours. It won't be shown again.
```
Windows (PowerShell as Administrator):
```
irm https://get.agents.tamidi.com/install.ps1 | iex
fleet-host register --token flreg_7c…a91c
```
- The installer URL and `--api` follow the console's environment (staging: `https://get.staging.agents.tamidi.com/install.sh` and `--api https://api.staging.agents.tamidi.com`).
- Size is auto-detected; there are no size flags.
- If the dialog is closed before copying, the owner cancels the row or lets it expire and clicks Add computer again.

---

## 5. Registration token

| | |
|---|---|
| Created | Only by Add computer, for one named computer |
| Format | `flreg_` + 32 random hex characters (128 bits) |
| Valid | **Once**, within **24 hours** |
| Shown | Once, inside the command |
| Stored | On the `INVITED` computer record: sha256 hash, last 4, expiry. Cleared once used. |
| Used for | Only the register call. Never stored on the machine, never used again. |
| Cancel | Cancel on the `INVITED` row → computer `DELETED` (`CANCELLED`), name freed |

There is no company-wide token, no "show / rotate" block, and no token generated as a side effect of opening Settings.

The token is single-use, so the copy left in shell history is useless after registration.

---

## 6. Install (`install.sh`, `install.ps1`)

**macOS and Linux** (`apps/fleet-host/install/install.sh`, plain POSIX `sh`: runs under dash, bash, macOS `/bin/sh`):
```
curl -fsSL https://get.agents.tamidi.com/install.sh | sudo sh
curl -fsSL https://get.agents.tamidi.com/install.sh | sudo sh -s -- --force
curl -fsSL https://get.agents.tamidi.com/install.sh | sudo sh -s -- --uninstall [--force]
```

**Windows** (`apps/fleet-host/install/install.ps1`, PowerShell 5.1 and 7, as Administrator):
```
irm https://get.agents.tamidi.com/install.ps1 | iex
& ([scriptblock]::Create((irm https://get.agents.tamidi.com/install.ps1))) -Force
& ([scriptblock]::Create((irm https://get.agents.tamidi.com/install.ps1))) -Uninstall [-Force]
```

| | Linux | macOS | Windows |
|---|---|---|---|
| Binary | `/usr/local/bin/fleet-host` | `/usr/local/bin/fleet-host` | `%ProgramFiles%\fleet-host\fleet-host.exe` (added to machine PATH) |
| State | `/var/lib/fleet-host/<name>/` | `/Library/Application Support/fleet-host/<name>/` | `%ProgramData%\fleet-host\<name>\` (ACL: SYSTEM, Administrators) |
| Service | systemd template `fleet-host@.service` | LaunchDaemon `com.tamidi.fleet-host.<name>` | Task `\fleet-host\<name>` (SYSTEM, at boot) |
| Needs | curl, openssl, gzip (preinstalled) | curl, openssl, gzip (preinstalled) | nothing extra |

- Detects OS and CPU (x64 / arm64; a Rosetta shell on Apple silicon gets the arm64 binary).
- **Skips if already installed**: `fleet-host --version` works → prints the version and the `--force` hint. A broken binary counts as missing.
- Downloads the version named in `/fleet-host/latest-<os>` (`linux`, `darwin`, `windows`), checks the signature of `SHA256SUMS` with the release public key in the script (`openssl` on macOS / Linux, .NET ECDSA on Windows), then the archive against `SHA256SUMS`, then that the binary runs. Any mismatch: nothing is installed.
- Replaces the binary by a rename in the same directory; `--force` reinstalls and restarts the computers already running (on Windows their tasks are stopped while the file is replaced).
- **Never touches registrations** (state directories, keys, computer ids). Installs only the binary (and on Linux the systemd unit template).
- `--uninstall`: removes the binary (and template). Refuses while any computer is registered on the machine. `--uninstall --force` unregisters each computer first (refused for a computer in use) and stops at the first refusal.

**Self-update.** A running fleet-host follows the latest release of its environment for its OS (`get.<domain>/fleet-host/latest-<os>`,
`get.` beside the `api.` it was registered with), so a fix lands on every computer without a reinstall. It looks 5 min
after it starts, then hourly, and at once when the platform answers `FLEET_HOST_OUTDATED`. A release is taken only when
`SHA256SUMS.sig` verifies with the release public key built into the binary (`apps/fleet-host/release-key.pub.pem`;
packaging refuses a signing key that doesn't match it), the archive matches its checksum, and the new binary runs
(`--version` gives the release's version). The binary is replaced by a rename in its directory (on Windows the running
one is moved aside to `.fleet-host.old.exe`, removed at the next start); the process exits with 75 and its service
starts the new one (systemd `Restart=on-failure`, launchd `KeepAlive`, on Windows a detached `schtasks /Run`). Several
computers on one machine share the binary: one replaces it (a lock file beside it), the others restart on it. The
agents' containers keep running across the restart. `FLEET_HOST_AUTO_UPDATE=off` in the service's environment turns it
off; a run from source never updates.
- `irm | iex` runs in the caller's session, so `install.ps1` fails with `throw`, never `exit`.

---

## 6a. Build and release

`fleet-host` is distributed **only from our own domain**: no npm, no Node or package manager needed on the machine.

### Hosts
| Environment | Installer host |
|---|---|
| Production | `https://get.agents.tamidi.com` |
| Staging | `https://get.staging.agents.tamidi.com` |

Same pattern as the web apps: the prefix `www/get` of the platform bucket, behind its own CloudFront distribution (cdk `InstallerWebStack`, origin access control, `CachingOptimized` so each object's own Cache-Control applies, no SPA fallback: a missing file is a 404). The existing `*.<domain>` certificate covers `get.`. The deploy role already writes `www/*`.

### Layout
```
/install.sh
/install.ps1
/fleet-host/latest-linux                         → "0.2.0"
/fleet-host/latest-darwin                        → "0.2.0"   (stays on the last release that has darwin binaries)
/fleet-host/latest-windows                       → "0.2.0"
/fleet-host/latest                               → "0.2.0"   (the newest release, for binaries that predate latest-<os>)
/fleet-host/0.2.0/fleet-host-linux-x64.gz
/fleet-host/0.2.0/fleet-host-linux-arm64.gz
/fleet-host/0.2.0/fleet-host-darwin-x64.gz
/fleet-host/0.2.0/fleet-host-darwin-arm64.gz
/fleet-host/0.2.0/fleet-host-windows-x64.zip
/fleet-host/0.2.0/fleet-host-windows-arm64.zip
/fleet-host/0.2.0/SHA256SUMS                      checksums of the archives
/fleet-host/0.2.0/SHA256SUMS.sig                  ECDSA P-256 / SHA-256, DER (openssl)
/fleet-host/0.2.0/SHA256SUMS.p1363                the same signature as raw r||s (.NET)
```
- Versioned paths are immutable (`Cache-Control: public, max-age=31536000, immutable`).
- `install.sh`, `install.ps1` and the `latest*` pointers are short-cache (`max-age=60`), so a release shows up within a minute without an invalidation.
- A binary is about 125 MB (Node inside); archived about 40 MB.

### Binary
- **Node single executable application (SEA)** per target: `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `windows-x64`, `windows-arm64` (`apps/fleet-host/scripts/build.mjs`).
- The CLI is bundled first (esbuild, CommonJS) with `common/host-protocol` inlined (a decorator-free module of the shared package); the binary has no runtime dependencies.
- The bundle is injected (postject) into the official Node binary of the same version, downloaded from nodejs.org and checked against its `SHASUMS256.txt`. darwin binaries are built on macOS and signed ad hoc (`codesign`).
- The version is baked in at build time and reported by `--version`, `register` and every sign-in (minimum-version check, §8).

### Signing
- **ECDSA P-256** (not minisign: nothing to install on the machine; `openssl` ships with macOS and Ubuntu, .NET with Windows). The private key is the GitHub Actions secret `FLEET_HOST_SIGNING_KEY` (made once with `apps/fleet-host/scripts/release-key.mjs`).
- `scripts/package-release.mjs` archives the binaries, writes `SHA256SUMS`, signs it twice (DER and raw r||s), and fills the base URL and the public key into `install.sh` / `install.ps1`.

### Pipeline
- **Reusable `deploy-fleet-host.yml`:** build on Ubuntu (linux + windows targets) and on macOS (darwin targets), then one publish job: package and sign, upload `/fleet-host/<version>/`, then the `latest*` pointers, then `install.sh` / `install.ps1` (so nothing points at a version that is not fully uploaded).
- **A failed build leg doesn't stop the release** (e.g. the macOS minutes run out): the legs run independently (`fail-fast: false`, `continue-on-error`), publish ships whatever built, and writes `latest-<os>` only for the OSes in the release; a missing OS stays on its last release and the run shows a warning. Nothing is published only when no leg builds.
- **Staging** (`staging.yml`): a push to `main` that touches `apps/fleet-host` or `shared/common/src/host-protocol.ts` publishes a pre-release (`<version>-staging.<sha>`).
- **Production** (`release-please.yml`): the `fleet-host` release publishes `<version>`.
- Uses the existing GitHub OIDC deploy role per environment.

---

## 7. Registration flow

1. **Owner** runs `sudo fleet-host register --token …` (Windows: as Administrator, without sudo).
2. **Machine, preflight** (everything that can fail locally fails before the token is used up):
   - must run as root / Administrator;
   - the service manager must be there (systemd running, `launchctl`, `schtasks`); otherwise: "Nothing was registered; the token still works";
   - `POST /host/register/preview {token}` → `{ name, expiresAt }` (does not consume the token);
   - refuse if a computer with that name is already registered on this machine.
3. **Machine, prepare:**
   - detect facts: OS name (`/etc/os-release`, `sw_vers`, `os.version()`), arch, CPU, memory (cgroup limit on Linux), disk (`statfs`), capabilities (container runtime `docker` / `podman` on PATH; rootless possible on Linux: `newuidmap`, `/etc/subuid`, cgroup v2; browser);
   - generate an **Ed25519 keypair**; write `key.pem` (0600) and `config.json` (`computerId`, `name`, `api`) to the state directory (0700; on Windows SYSTEM and Administrators only). The private key never leaves the machine.
4. **Machine → server** `POST /host/register` with token, public key, facts, capabilities, version.
5. **Server:** one conditional update on the `INVITED` computer matching `{ tokenHash, tokenExpiresAt > now }`:
   - fills in public key, facts, `registeredAt`, version;
   - status → `ONLINE`;
   - clears the token fields;
   - two machines with the same token cannot both succeed.
   Logs `registered computer`. Failed attempts rate-limited per IP; invalid and expired tokens get the same error.
6. **Machine:** creates and starts the computer's service (§6 table), prints:
   ```
   ✓ Registered "home-server-1" (16 vCPU · 32 GB · 400 GB disk)
   ✓ Started the fleet-host service for home-server-1 (systemd)
   It now shows as Online · Free in Settings → Computers.
   ```
7. **Service** `fleet-host run <name>`: signs in, sends heartbeats; the row shows **Online · Free**.

Capabilities are a report, not a registration gate. A machine without a container runtime registers fine and shows `Online · not ready: no container runtime`; Give computer is disabled for it.

### Failure cases

| Case | Result |
|---|---|
| Token invalid / expired / cancelled / used | Rejected: "ask for a new one in Settings → Computers" |
| Company computer limit reached | Rejected at Add computer |
| Name already used in the company | Rejected at Add computer (`COMPUTER_NAME_TAKEN`) |
| Instance with that name already on this machine | Refused locally before the token is used |
| `register` run again for an existing instance | Refused: `unregister` first |
| `fleet-host` too old | `FLEET_HOST_OUTDATED` with the minimum version; fleet-host updates itself to the latest release (or reinstall with `--force`) |

### What is stored where

| | Machine | Server |
|---|---|---|
| Registration token | Nothing | Hash, last 4, expiry (until used) |
| Computer identity | Private key, `computerId` | Public key, `computerId` |
| Session | Short-lived access token, in memory | — |

A database leak yields no usable token and no computer key.

---

## 8. Running: sign-in and heartbeat

- **Sign-in** `POST /host/session`: `fleet-host` signs `computerId.timestamp` with its key (±60 s, and newer than the last accepted timestamp, to stop replays).
  - `ONLINE` / `OFFLINE` → access token (15 min, audience `host`), renewed continually.
  - `REMOVED` → `{ removed: true }` only. No token, no commands.
  - `DELETED` / unknown → `UNKNOWN_COMPUTER`. `fleet-host` logs and backs off, and **never wipes on this answer**.
  - Version below minimum → `FLEET_HOST_OUTDATED`.
- **Heartbeat** `POST /host/heartbeat` every 30 s: CPU %, RAM %, disk used, version → `lastSeenAt`, `OFFLINE → ONLINE`. The response carries `removed: true` if the computer was removed since sign-in.
- CPU / RAM usage is the **machine's** usage, so the owner sees pressure from other computers on the same PC.
- **Sweeper**: a Claire job (`COMPUTER_SWEEP_JOB`, every 15 minutes; as in myshop-v2): `ONLINE` with `lastSeenAt` older than 90 s → `OFFLINE`; `INVITED` past expiry → `DELETED` (`EXPIRED`). On AWS an EventBridge Scheduler schedule invokes the API Lambda (`AwsJobScheduler`); locally a scheduler in the process, coordinated through Redis (`LocalJobScheduler`). `POST /job` syncs the schedules; the backend deploy calls it.
- Transport in this phase: HTTPS polling. WSS arrives with laptop commands in the later phase.

## 8a. WSS authentication (later phase)

The WSS connection authenticates as **the computer**, never as a person. No user session or login command exists on the machine.

**How the platform knows the tenant:** it never asks the client. The key proves the `computerId`, the computer record gives the `tenantId`, and the connection inherits both. A `tenantId` in any request body is ignored.

1. **Sign-in** `POST /host/session`: `{ computerId, ts, signature }`. The server loads the computer by `computerId`, verifies the signature against its `publicKey`, checks `ts` and status, and reads `tenantId` **from the record**.
2. **Access token** signed by the platform: `{ sub: computerId, tenantId, aud: "host", exp: now + 15 min }`.
3. **`$connect`** with `Authorization: Bearer <token>` (header, not query string, to keep it out of logs). The Lambda authorizer verifies signature / `exp` / `aud`, takes `computerId` and `tenantId` from the claims, checks the computer is still `ONLINE` / `OFFLINE`, and passes them as authorizer context.
4. **Connection record** `{ connectionId, computerId, tenantId, connectedAt }`. Every later message is resolved through `connectionId`, never through the message body.
5. **Lifetime:** API Gateway closes WebSocket connections after 2 h (10 min idle). `fleet-host` pings every few minutes and reconnects with a fresh token before the 2 h limit.
6. **Remove:** the server pushes `removed`, then closes the connection; the next sign-in returns only `{ removed: true }` and the ACK / cleanup flow of §9 follows.

---

## 9. Remove computer

### Rule: an assigned computer must be taken back first
- Console: **Remove** is disabled on a computer in use: "Minh is using this computer. Take it back first." (links to the agent).
- Server: `DELETE /company-settings/computers/:id` → `COMPUTER_IN_USE` (409) when an agent is assigned.
- Machine: `fleet-host unregister <name>` refuses the same way. No `--force` bypass.
- An offline computer in use can still be freed: take back becomes the **forced** take back (later phase), then Remove.

**No race between Give and Remove:** the claim lives on the Computer record (`agentId`), so both are conditional updates on the same document:
- Give: `{ _id, status: ONLINE, agentId: null } → set agentId`
- Remove: `{ _id, status ∈ {ONLINE, OFFLINE}, agentId: null } → REMOVED`

Exactly one wins.

### Flow
1. Owner clicks Remove (or runs `fleet-host unregister <name>` on the machine).
2. Server: status → `REMOVED`, `removedAt` set, `active` unset (name freed), billing stops, logs `removed computer`.
3. **Connected machine:** the next heartbeat (≤ 30 s) returns `removed: true`.
   **Unreachable machine:** the row stays `REMOVED` with "waiting for the machine to clean up · last seen …". When it reconnects, sign-in returns `{ removed: true }`.
4. `fleet-host` **writes a local `removed` marker first**, then sends `POST /host/removed-ack` signed with the computer key.
5. Server: `REMOVED → DELETED` (`endReason: REMOVED`), `cleanupAckAt` set, sensitive fields cleared, logs `cleaned up computer`. Idempotent.
6. `fleet-host` cleans up **in the service's own process**: the state directory first (marker last), then the service definition, and exits 0, which the service manager does not restart. It does not stop its own service: systemd gets `disable` without `--now`; on Windows deleting the task leaves the running process alone; on macOS unloading the job is the very last step and ends the process.
7. If cleanup is interrupted, the next start finds the marker and finishes without contacting the server; a service that starts and finds no state at all removes itself. The instance never reconnects.

### Forget
A `REMOVED` computer whose machine is gone for good (formatted, sold) would wait forever. **Forget** moves it to `DELETED` (`endReason: FORGOTTEN`, `cleanupAckAt` empty). If that machine ever returns, it gets `UNKNOWN_COMPUTER` and does not wipe; the owner can run `sudo fleet-host cleanup <name>` by hand.

### Local cleanup leaves no remnants of that computer

| What | How | Phase |
|---|---|---|
| Service (Linux) | `disable` (removes the wants symlink), delete drop-ins, `daemon-reload`, `reset-failed` | now |
| Service (macOS) | delete the LaunchDaemon plist, `launchctl bootout` | now |
| Service (Windows) | `schtasks /Delete`; the `\fleet-host` folder goes with its last task | now |
| State directory | key, `computerId`, config, logs | now |
| `removed` marker | deleted **last** | now |
| Laptop containers, volumes, networks, images | stop the instance's rootless Docker, delete its data dir | later |
| OS user `fleet-<name>` | `userdel -r`, `/etc/subuid` / `/etc/subgid` entries, linger file | later |
| Firewall rules (LAN / metadata block) | delete the instance's nftables table | later |

- Every step is idempotent.
- The computer's service runs **as root / SYSTEM** (trusted, like `dockerd`); the laptop runs unprivileged under `fleet-<name>` with rootless Docker.
- Instance logs go to files in the state directory so cleanup removes them; the journal / launchd log gets only start / stop lines.
- The shared binary (and the Linux unit template) stay; they are removed with `--uninstall`.
- `sudo fleet-host cleanup <name>` runs the same steps by hand (a forgotten computer, leftovers).

---

## 10. Identity in audit, billing and analytics

The name is a label and can be reused after removal. **Everything that identifies a computer uses its `_id`.**

| Where | Key |
|---|---|
| Activity / audit | `objectType: COMPUTER`, `objectId`; `object` keeps the name at the time, for display only |
| Billing | `computerId`, prorated from `registeredAt` to `removedAt` |
| Agent link | `Computer.agentId` ↔ `Agent.computerId` |
| Sign-in, heartbeat, commands | `computerId` (key registered to it) |
| Registration token | on the computer record itself |

- Computer records are **never hard-deleted**.
- Name uniqueness applies only to active computers: unique `{ tenantId, name }` partial on `{ active: true }` (Mongo partial indexes cannot express `status ≠ REMOVED`).
- In the tenant UI, a reused name shows as `home-server-1 (removed)`; activity entries for a deleted computer show `home-server-1 (deleted)` as plain text.

### The `DELETED` record

| Keep (billing, analytics) | Clear (sensitive) |
|---|---|
| `_id`, `tenantId`, `kind`, `endReason` | `name` |
| `createdAt`, `registeredAt`, `removedAt`, `deletedAt`, `cleanupAckAt` | `publicKey`, `lastAuthTs` |
| OS / arch / CPU / memory / disk, capabilities | token fields, metrics |

The platform admin still sees only counts and billing (§14a).

---

## 11. Implementation changes (phase 1, done)

### 11.1 `shared/common`

**`models/computer.ts`**

| Field | Change |
|---|---|
| `status` | `INVITED, ONLINE, OFFLINE, REMOVED, DELETED` |
| `endReason?` | new: `CANCELLED, EXPIRED, REMOVED, FORGOTTEN` |
| `name` | optional (cleared at `DELETED`) |
| `active?: boolean` | new: `true` while `INVITED / ONLINE / OFFLINE`, unset otherwise |
| `tokenHash?`, `tokenLast4?`, `tokenExpiresAt?` | new |
| `publicKey?`, `lastAuthTs?` | new |
| `agentId?` | new: the single assignment claim |
| `fleetHostVersion?`, `memoryGb?`, `containerRuntime?`, `rootless?` | new; keep `os`, `arch`, `cores`, `diskTotalGb`, `browser`, metrics |
| `createdBy`, `registeredAt?`, `removedAt?`, `deletedAt?`, `cleanupAckAt?` | new |
| `kind` | optional until registration (`DOCKER` for `fleet-host` on Linux) |
| `slots` | removed |

Indexes: `{ tenantId }`; unique `{ tenantId, name }` partial on `active` existing; unique `{ tokenHash }` partial on `tokenHash` existing (ClaireJS `@Index(..., { unique: true, ifExist: [...] })`).

**`host-protocol.ts`** (new, exported as `common/host-protocol`, no decorators): name pattern, token prefix and lifetime, signed message formats, signature window, heartbeat / offline intervals, minimum `fleet-host` version, error names. Shared by the backend and `fleet-host`.

**`models/agent.ts`**: remove `computerSize`; keep `computerId`.
**`agent.ts`**: remove `ComputerSize`, `COMPUTER_SIZES`.
**`models/tenant.ts`**: remove `registrationTokenHash`, `registrationTokenLast4`.
**`models/activity.ts`**: add `objectType?` (`COMPUTER | AGENT | PROJECT`), `objectId?`, `actorUserId?`.

**DTOs**
- `dtos/company-settings.ts`: `SettingsComputers` drops `token` / `tokenLast4`; `SettingsComputer` replaces `agents: string[]` with `agent?: { id, name }` and adds `tokenExpiresAt`, `memoryGb`, `fleetHostVersion`, `removedAt`; new `AddComputerBody { name }`, `AddComputerResponse { computer, token, expiresAt }`; remove `RegistrationToken`.
- `dtos/agent.ts`: drop `slots`, `used` from `ComputerOptions` and `size` from `AssignComputerBody`.
- New `dtos/host.ts`: register preview, register, session, heartbeat, removed-ack.

### 11.2 Backend

**Console endpoints** (`company-settings-controller.ts`, member auth)

| Endpoint | Behaviour |
|---|---|
| `GET /company-settings`, `GET /company-settings/computers` | Computers except `DELETED`; no token generation (remove the side effect at line 75) |
| `POST /company-settings/computers {name}` | Validate format; `maxComputers` against active computers; cap `INVITED` at 5; create `INVITED` + token; `COMPUTER_NAME_TAKEN` on clash; return token once; log `added computer` |
| `POST /company-settings/computers/:id/cancel` | `INVITED` → `DELETED` (`CANCELLED`) |
| `DELETE /company-settings/computers/:id` | Conditional → `REMOVED`, else `COMPUTER_IN_USE` |
| `POST /company-settings/computers/:id/forget` | `REMOVED` → `DELETED` (`FORGOTTEN`) |
| `POST /company-settings/registration-token` | removed |

**Machine endpoints** (new `host-controller.ts`, `/host/*`)

| Endpoint | Auth | Behaviour |
|---|---|---|
| `POST /host/register/preview` | token | `{ name, expiresAt }`, no consumption; rate-limited |
| `POST /host/register` | token | Atomic consume + fill in (§7) |
| `POST /host/session` | key signature | Access token / `removed` / `UNKNOWN_COMPUTER` / `FLEET_HOST_OUTDATED` (§8) |
| `POST /host/heartbeat` | access token | Metrics, `lastSeenAt`, `removed` flag |
| `POST /host/removed-ack` | key signature | `REMOVED` → `DELETED`, clear fields; idempotent |
| `POST /host/unregister` | access token | Same conditional as console Remove |

**Agent controller** (only what removal needs)
- Give computer: conditional `{ status: ONLINE, agentId: null }` on Computer → set `agentId`, then `Agent.computerId`. Remove slot counting and `size` (`agent-controller.ts:304-322`).
- Take back and archive also clear `Computer.agentId`.
- `/agent-computers`: only `ONLINE`, free computers.

**Jobs** (Claire jobs, as in myshop-v2; the custom `jobs.ts` is gone): `JobSchedulerProvider` in `app.ts` (`LocalJobScheduler` + Redis locally, `AwsJobScheduler` on AWS with `API_LAMBDA_FUNCTION_ARN`, `SCHEDULER_LAMBDA_FUNCTION_ROLE_ARN`, `JOB_NAMESPACE` set on the Lambda by cdk), `CronJobRepo` / `Job` model, `controllers/jobs/computer-job-controller.ts` (`@Job(COMPUTER_SWEEP_JOB)`: `ONLINE` → `OFFLINE` after 90 s; expired `INVITED` → `DELETED` (`EXPIRED`)), `POST /job` syncs `CRON_JOBS` (called by `deploy-backend.yml`).

**Billing / platform admin**
- `admin-billing.ts`: bill each computer from `registeredAt` to `removedAt` or month end; never-registered computers are not billed. Replaces the `computerCreatedAt` input.
- `admin-tenant-service.ts`: project `registeredAt` / `removedAt`; counts only registered, active computers; never read names.

**Activity**: `added computer`, `cancelled computer`, `registered computer`, `removed computer`, `forgot computer`, `cleaned up computer`, each with `objectType` / `objectId`. Existing agent and project entries get `objectType` / `objectId` in the same pass.

**Errors** (`utils/errors.ts`): `COMPUTER_NAME_TAKEN`, `COMPUTER_IN_USE`, `TOKEN_INVALID`, `UNKNOWN_COMPUTER`, `FLEET_HOST_OUTDATED`.

**Migration**: drop tenant token fields, `Computer.slots`, `Agent.computerSize`; add indexes; existing computers get `active: true`, `registeredAt = createdAt`, `agentId` from their agents.

### 11.3 `fleet-host` (`apps/fleet-host`)

| Command | Use |
|---|---|
| `register --token <t> [--api <url>]` | §7 |
| `run <name>` | Used by the unit: sign-in, heartbeat, removal handling (§8, §9) |
| `status` | Local computers: name, `computerId`, connection, version |
| `unregister <name>` | Remove a free computer from this machine |
| `cleanup <name>` | Idempotent local cleanup; manual fallback |
| `--version` | Version |

- State: `<state root>/<name>/{config.json, key.pem, removed, logs/}` (§6 table).
- Services: `src/service.ts` (systemd template + drop-in when not the installed binary; launchd plist with `KeepAlive.SuccessfulExit = false`; Task Scheduler XML, SYSTEM, at boot, restart on failure).
- `install/install.sh`, `install/install.ps1` (§6).
- Build: `scripts/build.mjs` (esbuild bundle → Node SEA per target), `scripts/package-release.mjs` (archives, `SHA256SUMS`, signatures, installers), `scripts/release-key.mjs` (§6a).
- Tests: argument parsing (names), key signatures as the platform verifies them, state removal (marker last), removal handshake (ACK, unknown computer, not removed, unreachable platform), runner (never wipes on `UNKNOWN_COMPUTER`, finishes an interrupted cleanup, removes an orphaned service, stops when outdated), service definitions per OS.

### 11.3a Release (§6a)

- **cdk repo:** `InstallerWebStack` per environment (CloudFront for `get.<env host>` on `www/get` of the platform bucket, Route 53 record; the shared `*.<domain>` certificate), added to the bucket policy like the SPAs. The API Lambda gets the three job-scheduler variables.
- **Monorepo:**
  - `yarn build-fleet-host` builds the bundle; `node apps/fleet-host/scripts/build.mjs --targets …` the binaries.
  - `.github/workflows/deploy-fleet-host.yml` (§6a); `release-please.yml` and `staging.yml` call it.
  - `ci.yml`: Redis for the e2e backend (local job scheduler); `sh -n` on `install.sh`.
  - Secret: `FLEET_HOST_SIGNING_KEY` per environment.

### 11.4 Console (`apps/console-web`)

- `components/settings-computers`, `pages/settings.tsx`: remove the token block, rotate and token state; add the Add computer dialog (§4).
- Rows by status:

| Status | Row |
|---|---|
| `INVITED` | "Waiting for registration · expires in 23h" · **Cancel** |
| `ONLINE` / `OFFLINE` | facts, CPU / RAM / disk, version, last seen, **Free** or agent name · **Remove** (disabled with hint when in use) |
| `REMOVED` | "Removed · waiting for the machine to clean up · last seen …" · **Forget** |

- `pages/agent-setup.tsx` (Give computer): free computers only; remove slots text and size picker.
- i18n: `settings.*` and `team.*` in **en** and **vi**.

### 11.5 Docs, design, tests

- `ai-agent-fleet-design.md`: link this doc from §6; fix §4 / §6 wording that says the laptop is created at hiring (hire → `NO_COMPUTER` → Give computer).
- `design/screens/Settings.dc.html`: Add computer dialog and new rows. `AgentSetup`, `CreateAgent`, `HireSecretary`: remove slots text.
- `apps/fleet-host/README.md`: commands and state layout.
- Backend tests: single-use token (incl. concurrent), expiry, name clash and reuse after Remove, Give vs Remove race, session states, ACK → `DELETED` with fields cleared, billing interval.
- e2e: Add computer → commands → Cancel; register via a fake host signing with a test key → row Online; Remove → ACK → row gone.

---

## 12. Later phase: Give / Take back (summary)

Not implemented in this phase; recorded so the registration design fits it.

- **Give computer:** `NO_COMPUTER → EQUIPPING → AVAILABLE`. Server claims the computer (`agentId`), bumps the agent's **lease epoch**, sends `provision{agentId, imageDigest, epoch}`. `fleet-host` creates the laptop (rootless Docker under `fleet-<name>`, own network, LAN and `169.254.169.254` blocked, limits = whole machine minus a small reserve, high `oom_score_adj`, signed image pinned by digest). The runtime fetches secrets with a short-lived **laptop token** bound to `(agentId, computerId, epoch)`, hydrates from S3, reports ready.
- **Take back:** `→ RETURNING → NO_COMPUTER`. Checkpoint (push WIP, handoff, sync to S3), then `fleet-host` wipes container + volume, confirms; server bumps epoch, revokes laptop token, clears `agentId`.
- **Wind-down (built):** the checkpoint is shared with **Deactivate** (`AgentLifecycleService.windDown`). A working agent waits in `RETURNING` / `DEACTIVATING` with `windDown` set until it reports done; one that isn't working completes at once; the owner can **Finish now**. The runtime will report through the same completion. A deactivated agent keeps its computer and projects, gets no new project, task or computer, and can still be taken back.
- **Forced take back** (computer offline): revoke immediately (epoch bump, rotate the agent's model key, invalidate mail sessions), warn about unsynced work; the machine wipes when it reconnects.
- **Move:** take back from A, then give B. Never two live laptops.
- Every laptop call carries the epoch; stale epochs are rejected.
- WSS replaces heartbeat polling for commands.

---

## 13. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Owner approval of new computers | **Not needed.** The single-use 24 h token, created by a signed-in member for a named computer, is the safeguard. |
| 2 | Forget, and one `DELETED` status with `endReason` | **Yes** |
| 3 | Rename after registration | **Not allowed** (the name is also the local unit / user name); remove and add again |
| 4 | Installer URL | **`get.agents.tamidi.com`** (staging `get.staging.agents.tamidi.com`) |
| 5 | Packaging and distribution | **Node SEA single binary**, archived, `SHA256SUMS` signed with **ECDSA P-256** (checked with `openssl` / .NET, nothing to install), served from our own domain. **No npm.** (§6a) |
| 6 | Heartbeat transport | **HTTPS polling** now; WSS with the laptop-command phase, authenticated by the computer key (§8a) |
| 7 | `fleet-host login` / user sessions on the machine | **None.** The computer key covers every connection after registration. |
| 8 | Platforms | **Linux, macOS and Windows**, x64 and arm64. One install command per OS family in the dialog. |

Still needed before the release pipeline runs: the release key (`node apps/fleet-host/scripts/release-key.mjs > release-key.pem`), stored as the GitHub Actions secret `FLEET_HOST_SIGNING_KEY` in the `staging` and `production` environments.
