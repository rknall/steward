# Steward

[![CI](https://github.com/rknall/steward/actions/workflows/ci.yml/badge.svg)](https://github.com/rknall/steward/actions/workflows/ci.yml)
[![Release](https://github.com/rknall/steward/actions/workflows/release.yml/badge.svg)](https://github.com/rknall/steward/actions/workflows/release.yml)
[![Latest release](https://img.shields.io/github/v/release/rknall/steward?sort=semver)](https://github.com/rknall/steward/releases/latest)
[![License](https://img.shields.io/github/license/rknall/steward)](LICENSE)
[![GitHub Sponsors](https://img.shields.io/github/sponsors/rknall)](https://github.com/sponsors/rknall)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-rpk79-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/rpk79)

Steward is a modular automation framework for [The Settlers Online](https://www.thesettlersonline.com/). It ships as one userscript for the Adobe AIR 32 TSO client. It is a clean-sheet replacement for [autoTSO](https://github.com/adly98/autoTSO) with the same runtime constraints. It has three layers:

- **Kernel**: task scheduler with priority tiers and cooperative round-robin, action queue, settings store, logger and the in-game UI shell.
- **Core library**: general TSO operations (zones, buildings, specialists, deposits, packets, locale, events) shared by every module.
- **Modules**: opt-in automation. Each module declares `isReady` and `plan`, and the kernel runs it.

The Release workflow builds and publishes releases. The badge above shows the latest one.

The full documentation for steward is available [here](https://rknall.github.io/steward/)

## Thanks

Steward builds on the work of others. A big thank you goes to them:

- [fedorovvl](https://github.com/fedorovvl), creator of the community [The Settlers Online client](https://github.com/fedorovvl/tso_client) that steward runs in.
- [adly98](https://github.com/adly98), creator of the community project [autoTSO](https://github.com/adly98/autoTSO), which steward is modelled after.
- Blue Byte and ClipSoft, for creating The Settlers Online and keeping such a great game running.

## Modules

| Module | What it does |
|---|---|
| adventures | Runs adventure templates and scenario files as persisted series of maps, from home back to home, with pause and resume. |
| collect | Clicks map pickups on the home island and the quest objects that open quests wait for on adventures. |
| diagnostics | Read-only probes on the Settings screen that dump kernel, host and specialist state to the log. |
| eventcalc | Read-only event calculator: estimate of explorer event items and refill calculator for event fields. |
| explorers | Sends idle explorers to the task chosen by the precedence chain in `docs/CORE_USAGE.md`. |
| geologists | Sends idle geologists to deposit-search tasks, up to the wanted number of deposits per type. Also sends them for quest steps that ask for searches. |
| mail | Opens the mail types you choose (loot and treasure finds, geologist finds, adventure loot, adventure shipments, gifts, battle reports) on the home island, from a card on the Mail tab. |
| mining | Builds, upgrades, pauses and buffs the mines and masons on the home island. |
| production | Keeps the timed production queues of the home island busy with automatic orders and buffs, managed in its own Steward production window. |
| quests | Runs the home-island quests that you turn on. Starts and reads them, makes and uses quest items, applies the buffs that a step asks for, puts refills on your deposits, pays costs, claims rewards and can run an adventure template or scenario that you pick. |
| updater | Checks GitHub Releases, installs a chosen release and steps down to an older one. |

## Install

The first install is manual.

1. Download `user_steward.js` from the [latest release](https://github.com/rknall/steward/releases/latest).
2. Put it in the TSO client's `userscripts/` folder.
3. Reload scripts from the client menu or restart the client. The `~Steward~` menu appears in game.

See the [user guide](https://rknall.github.io/steward/) for a walk-through of the UI and every module.

## Updates

After the first install, steward updates itself. The controls are in the `~Steward~ > Updates` menu and in the Updates section of the Settings screen.

- **Check:** steward quietly looks for a newer release on start (at most once per hour). It then looks again every 6 hours by default (`checkRegularly`, `checkEveryHours`: 1 to 24). A newer release adds a "New version available" entry beside `~Steward~` in the menu bar. There is no popup, and failures back off silently. Nothing installs without your confirmation, unless the opt-in automatic install is on. Automatic install only replaces a plain release with a newer plain release.
- **Install:** steward downloads the bundle from the `rknall/steward` release asset only. It verifies the size of the bundle, the SHA-256 digest that GitHub publishes and the version banner in it. The current profile's settings are backed up to `steward/backups/` (by default, steward keeps the newest 20 per profile), the old bundle is kept as `userscripts/user_steward.js.backup`, then the new bundle is written and scripts are reloaded.
- **Step down:** pick an older release from the version list. Steward restores the settings backup that it made when you left that version. If there is no exact match, steward uses the backup from the closest older version. If there is none, the settings stay as they are. Releases older than 0.12.0 have no updater, so a step down below 0.12.0 removes the updater. The list shows these releases only when the `showOldReleases` setting is on (off by default).
- **Test releases** appear with the `showPrereleases` setting. A running test (prerelease) build always sees them.
- **Development builds** (git describe ahead of a tag, or a dirty tree) are shown as such. They are alerted to newer releases like any build, but are never installed automatically. An unversioned `0.0.0` / `0.0.0-git` build is never offered an update.

## Develop

```bash
git clone https://github.com/rknall/steward.git
cd steward
npm ci                 # installs eslint, terser and the husky pre-commit hook
npm run lint           # AIR-compatible linting over src/
npm test               # zero-dependency test runner over tests/
npm run build          # produces build/user_steward.js
npm run release        # dry run: next version and release notes, changes nothing
```

The bundle is a single concatenated script. The source is under `src/`, split into kernel, core and modules. The build concatenates it into one file because Adobe AIR has no module system. See [`docs/MODULE_GUIDE.md`](docs/MODULE_GUIDE.md) for how to add a module.

Steward targets Adobe AIR 32, which has an outdated JavaScript engine. So `src/` uses no `let`/`const`, arrow functions, template literals, `Promise`, `Set`/`Map`, `.includes()`/`.startsWith()`/`.find()`, destructuring or spread. ESLint enforces this in CI. Full reference: [`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md).

The version comes from `git describe`. `package.json` holds the placeholder `0.0.0-git`. A `Bump: minor` or `Bump: major` trailer in a commit to main causes a CI release. See [`docs/RELEASING.md`](docs/RELEASING.md).

## Documentation

| Doc | What it covers |
|---|---|
| [User guide](https://rknall.github.io/steward/) (sources in `docs/userguide/` and `src/modules/*/guide/`) | How to install and use steward and each module. |
| [`docs/README.md`](docs/README.md) | Index of the documentation and a suggested reading order. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Kernel / core / module layering, lifecycle, bundle order. |
| [`docs/SCHEDULER.md`](docs/SCHEDULER.md) | Priority tiers, cooperative round-robin, tick model, queue contract. |
| [`docs/MODULE_GUIDE.md`](docs/MODULE_GUIDE.md) | Authoring a module from scratch. |
| [`docs/CORE_USAGE.md`](docs/CORE_USAGE.md) | Rules for calling `Steward.core.*`. |
| [`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md) | What Adobe AIR 32 supports and what it does not. |
| [`docs/TSO_API.md`](docs/TSO_API.md) | TSO client globals (`game`, `swmmo`, `loca`, `air.*`). |
| [`docs/LOGGING.md`](docs/LOGGING.md) | Category logger and file rotation. |
| [`docs/SCENARIOS.md`](docs/SCENARIOS.md) | Scenario runs: file format and known limits. |
| [`docs/WAVES.md`](docs/WAVES.md) | Wave runs: attack and buff lines within a wave. |
| [`docs/QUEUES.md`](docs/QUEUES.md) | Adventure queues: file format, hand-over between entries, Skip entry. |
| [`docs/RELEASING.md`](docs/RELEASING.md) | Version sources, the `Bump:` trailer, CI and manual releases. |
| [`docs/analysis/HOST_INTEGRATION.md`](docs/analysis/HOST_INTEGRATION.md) | How the AIR client loads userscripts and which globals it provides. |
| [`docs/analysis/PLAN.md`](docs/analysis/PLAN.md) | The original v0.1 plan (historical). |

## Support

Steward is free. If it saves you time, you can support it through [GitHub Sponsors](https://github.com/sponsors/rknall) or [Ko-fi](https://ko-fi.com/rpk79).

## License

GPL-3.0-or-later. See [`LICENSE`](LICENSE).
