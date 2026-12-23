# General Traits — Live Findings

> Status: **stub — not yet investigated**. The adventures module sends
> generals and carriers, but no steward code reads the traits of the General
> family (Generals + Carriers + Admirals + AdmiralCarriers). This file is a
> placeholder so that the trait catalog has the same structure across all
> three specialist families.

## When to fill this in

When a steward module needs to choose a general by trait, populate this
file. No module does this now: the user's templates and battle files name
the generals.

## What we already know

`spec.GetSpecialistDescription().getBaseType()` is 0 for a General. A base
type alone does not identify the family: the instance method
`spec.GetBaseType()` returns 18 for a Marshal. Because of this, `classify`
in `src/core/specialists.js` asks the host's `IsGeneral` and
`IsGeneralOrAdmiral`, and `isTransportGeneral()` for the carrier flavour.

The 27 Generals in our 2026-04-27 dump carry traits with these
`name_string` values (deduped):

```
Trait_GhostGeneral
Trait_FrostyGeneral
Trait_Anniversary2019General
Trait_Halloween2019General
Trait_Xmas2019General
Trait_LonerGeneral
Trait_AssassinGeneral
Trait_GeneralJuan
Trait_NarcissisticGeneral
Trait_MaryDoubleXP
Trait_MadScientist
Trait_Boris
Trait_Vargus
Trait_Sylvana
Trait_Miraculous
Trait_Smuggling
Trait_Resolute
Trait_Nutcracker
Trait_GetHiredMilitary
Trait_MedicResurrectLosses
```

The 28-Apr `angrywolf_specialists` dump adds:

```
Trait_TrembleBeard
```

…plus likely more not-yet-captured types. Re-run
`docs/analysis/dump_specialists.js` on a roster that includes the
generals you care about. Then use
`docs/analysis/parse-specialists-dump.js --family general` to list
them.

## Source dumps

These are local files. They are not in the repository.

- `docs/analysis/specialists-20260427-134729.json` — 27 generals,
  schema v2.
- `docs/analysis/user_provided/angrywolf_specialists-20260428-122935.json`
  — 27 generals plus 5 `baseType=12` and 2 `baseType=18` entries
  (the dump script labels each base type other than 0, 1 and 2 by its
  number. 18 is the base type of a Marshal, which is an Admiral. What 12
  is needs verification).

## Next step

When you open this file for real work:

1. Go through both dumps with `parse-specialists-dump.js --family general`
   to enumerate GetTypes and traits.
2. Pull effect details with the same Node one-liner pattern used in
   the explorer/geologist analysis. For the pattern, see commit
   `827ada7`. Modify the `family ===` filter.
3. Until in-game testing confirms a trait, document it with **GUESS**
   markers.
