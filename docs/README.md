# Steward Documentation

Start here if you are new to the codebase.

## Architecture and design

| Doc | What it covers |
|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Kernel / core / module layering. Lifecycle. Bundle order. |
| [`SCHEDULER.md`](SCHEDULER.md) | Priority tiers, cooperative round-robin, tick model, queue contract. |
| [`MODULE_GUIDE.md`](MODULE_GUIDE.md) | How to author a Steward module from scratch. |
| [`CORE_USAGE.md`](CORE_USAGE.md) | Rules every module author follows when calling `Steward.core.*`. |

## Runtime reference

| Doc | What it covers |
|---|---|
| [`COMPATIBILITY.md`](COMPATIBILITY.md) | Adobe AIR 32 JavaScript constraints. What is allowed, what crashes. |
| [`TSO_API.md`](TSO_API.md) | TSO client globals: `game`, `swmmo`, `loca`, `air.*`, host UI helpers. |
| [`analysis/HOST_INTEGRATION.md`](analysis/HOST_INTEGRATION.md) | How the AIR client loads userscripts and which globals it provides. |
| [`LOGGING.md`](LOGGING.md) | `Steward.kernel.log` contract, file rotation, configuration. |
| [`SCENARIOS.md`](SCENARIOS.md) | Scenario runs: file format and known limits. |
| [`WAVES.md`](WAVES.md) | Wave runs: buff lines, optional waves, template steps, the star step. |
| [`QUEUES.md`](QUEUES.md) | Adventure queues: file format, hand-over between entries, Skip entry. |
| [`RELEASING.md`](RELEASING.md) | Version sources, the `Bump:` commit trailer, CI and manual releases. |
| [`STYLE.md`](STYLE.md) | Wording rules for the documentation, based on ASD-STE100. |

## User guide

| Doc | What it covers |
|---|---|
| [`userguide/`](userguide/) | End-user HTML guide: install and the in-game UI (general pages here); each module's page lives in `src/modules/<id>/guide/`. `npm run guide` builds it to `build/userguide/`. |

## Planning

| Doc | What it covers |
|---|---|
| [`analysis/PLAN.md`](analysis/PLAN.md) | The original architectural plan for v0.1 (historical). Phasing P0 → P3, file scopes, decisions and their rationale. |

## Reading order

If you have never seen Steward before:

1. [`../README.md`](../README.md) — what it is, install, dev quickstart.
2. [`ARCHITECTURE.md`](ARCHITECTURE.md) — the three-layer model.
3. [`SCHEDULER.md`](SCHEDULER.md) — how modules get to run.
4. [`MODULE_GUIDE.md`](MODULE_GUIDE.md) — write your first module.

If you change core:

1. [`CORE_USAGE.md`](CORE_USAGE.md) — the rules that you will enforce.
2. [`TSO_API.md`](TSO_API.md) — what core sits on top of.
3. [`COMPATIBILITY.md`](COMPATIBILITY.md) — what you cannot do in the source.
