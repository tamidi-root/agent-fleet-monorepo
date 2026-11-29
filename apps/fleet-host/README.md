# fleet-host

Runs on a tenant machine (Linux, macOS, Windows; x64 and arm64). Each registration is one **computer**; a machine
can hold several. Design: `docs/computer-registration.md`.

## Install and register

From **Settings → Computers → Add computer** (the console shows these with a single-use token):

```bash
# macOS / Linux
curl -fsSL https://get.agents.tamidi.com/install.sh | sudo sh
sudo fleet-host register --token flreg_…
```

```powershell
# Windows, PowerShell as Administrator
irm https://get.agents.tamidi.com/install.ps1 | iex
fleet-host register --token flreg_…
```

## Commands

| Command | |
|---|---|
| `register --token <t> [--api <url>]` | register a computer; the name comes from the console |
| `status` | computers on this machine, their service and `computerId` |
| `unregister <name>` | remove a computer from the company and clean it up (refused while an agent uses it) |
| `cleanup <name>` | remove what is left of a computer on this machine (local only) |
| `run <name>` | the computer's service process (started by systemd / launchd / Task Scheduler) |
| `--version` | |

## Where things live

| | Linux | macOS | Windows |
|---|---|---|---|
| Binary | `/usr/local/bin/fleet-host` | `/usr/local/bin/fleet-host` | `%ProgramFiles%\fleet-host\fleet-host.exe` |
| State (key, config, logs) | `/var/lib/fleet-host/<name>/` | `/Library/Application Support/fleet-host/<name>/` | `%ProgramData%\fleet-host\<name>\` |
| Service | `fleet-host@<name>` (systemd) | `com.tamidi.fleet-host.<name>` (launchd) | `\fleet-host\<name>` (Task Scheduler) |

The private key never leaves the state directory. Removing a computer (console or `unregister`) leaves nothing of it
behind; the binary stays until `--uninstall`.

## Development

```bash
yarn fleet-host --help                    # from source (tsx)
yarn test                                 # unit tests (from the repo root)
node scripts/build.mjs                    # bundle: dist/fleet-host.cjs
node scripts/build.mjs --targets linux-x64,windows-x64 --version 0.1.0-local   # single binaries in dist/release
```

`FLEET_HOST_ROOT` overrides the state root (tests, local runs). Releases: `.github/workflows/deploy-fleet-host.yml`
builds every target (darwin on macOS), `scripts/package-release.mjs` archives and signs them with the release key
(`FLEET_HOST_SIGNING_KEY`, made once with `scripts/release-key.mjs`) and fills in `install/install.sh` /
`install/install.ps1`; the result is uploaded to `www/get` behind `get.<domain>`.

The laptop manager (`src/laptop/`) is the next phase: Give / Take back computer.
