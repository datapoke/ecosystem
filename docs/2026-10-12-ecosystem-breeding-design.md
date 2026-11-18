# The page breeds its own settings, so runs evolve toward an ecosystem that lasts

**Date:** 2026-10-12<br>
**Project:** `docker-images/ecosystem/ecosystem.html`, the WebGPU predator–prey simulation.<br>
**Status:** Design approved by Chris in chat on 2026-10-12 ("yes"), the spec approved ("go"), and implemented per `docs/2026-10-12-ecosystem-breeding-plan.md`.

## What Chris asked

- "what if we use a genetic algorithm to find the optimum settings? set certain invariants like reproduction threshold has to be less than max energy and greater than starting energy + bite, etc? basically cap the things that would be obvious cheap wins"
- "but make it part of the simulation itself, not just your test runs"
- The goal behind both, from earlier in the session: "see what you can get to break a million frames", where "a few false starts are okay as long as it lands on a stable run that lasts".

He did not answer whether evolution should run across runs or inside each organism. The approved design breeds across runs: selection inside one run rewards the individual hunter, not the ecosystem.

## Why

Hand tuning at 4K reached 675,500 frames at best. Runs are non-deterministic, because GPU atomics race, so one seed says little. Nearly every late death is the predators starving while thousands of animals live. The page itself runs every run Chris watches; letting it score each run and breed the next turns his viewing time into the search.

## Design

### Genes

A setting is a gene when its `SETTINGS` entry carries `breed: [lo, hi]`. The bounds live in the settings table, so no second list of ids exists. The genes and their bounds:

| Gene | Animals | Predators |
|---|---|---|
| Max age | 100–1600 | 150–6400 |
| Move energy | 0.05–1 | 0.05–1 |
| Starting energy | 20–150 | 30–200 |
| Bite | 50–200 | 50–250 |
| Max energy | 150–600 | 200–800 |
| Reproduction threshold | 70–600 | 80–800 |
| Speed | 0.3–1.5 | 0.5–2 |
| Diet size tolerance | 0.1–2 | 0.1–2 |
| Diet hue width (°) | 10–45 | 1–10 |

Also hue mutation 3–30° and mate hue tolerance 1–30°. The bounds hold the defaults Chris found by hand (2026-10-16), with room either side.

Capacities, plants, sensing radius, search budget, turn rate, size, the food hue offset and rendering are never genes: they stay as Chris sets them. The food hue offset is a colour scheme, 120° or 180° (Chris, 2026-10-12).

### Invariants

`repair(values)` runs on every bred genome before it runs, and is the only way one reaches the sim:

1. Each gene is clamped to its bounds. The lower bounds on move energy and the upper bounds on max age and speed block the cheap wins: free movement, immortality and outrunning everything.
2. Max energy is raised to at least starting energy + bite + 20. The bounds keep that inside max energy's own bound: at most 150 + 200 + 20 = 370 for animals and 200 + 250 + 20 = 470 for predators.
3. The reproduction threshold is clamped strictly between starting energy + bite and max energy:
   - A newborn needs at least two meals to breed.
   - Breeding never creates energy, because each parent pays more than a child starts with.
   - A threshold equal to max energy is reachable only by an exact meal, so it is excluded.
4. Every bred value is rounded to two decimals, so the panel shows readable numbers. No bound is finer than that, so move energy, speed and diet sizes stay fractional.

The diet hue bounds keep the range where colours moved during tuning. Colour is guarded there, not scored.

### Scoring

The app samples the census every 500 frames while breeding is on, and counts the samples in which a consumer population is at 97% of its capacity or more. When a run ends, its record is `{ frames, pinned }`, where `pinned` is the fraction of samples at the cap.

A genome's score is the weighted mean, over its runs, of `frames × (1 − pinned)`:
- A run that ended before 6,000 frames is a false start and weighs 0.25.
- Every other run weighs 1.

Averaging over runs absorbs the GPU's non-determinism. The pinned factor stops a capacity from passing for stability.

### The breeder

`Breeder` is a plain class in the core module, constructed from a saved state and a `random` function, the way `seedPopulation` takes one.

- **Pool:** up to 8 genomes, each with its run records and score, best first. A genome that falls out of the top 8 is dropped.
- **`record(genome, run)`:** adds the run to that genome's entry, creating the entry when the genome is new, then re-sorts the pool.
- **`next()`:** returns the genome for the next run, counting runs as it goes:
  - every third run replays the pool's least-run genome among its top 4, to firm up its score;
  - every other run returns `repair(child(a, b))` from two tournament picks;
  - `child` takes each gene from one parent or a blend of both, then with probability 0.3 adds Gaussian noise of 10% of the gene's range.
- **`best`:** the longest run recorded, kept apart from the pool so a dropped genome's run still counts.
- **`state`:** a JSON-safe snapshot of the pool, run count and best.

When the pool is empty, `next()` returns the current settings, so breeding begins from what Chris is running.

### App

- **The setting:** a new **Breeding** group holds one setting, `breed` ("Breed settings"), default off.
- **Restarts:** the app now restarts when either consumer species reaches 0, with breeding on or off. Before, it waited for the predators to die out.
- **When a run ends with breeding on:**
  1. The app records the run's settings, as they stand at the end, with its frame count and pinned fraction.
  2. It applies `breeder.next()` to the gene settings.
  3. It restarts, and the panel shows the new values.
- **Restart run:** with breeding on, the button discards the run unscored and starts a new child genome (`breeder.spawn`), bred from the pool, or from the current settings while the pool is empty (Chris, 2026-10-12).
- **Hand edits:** editing a gene by hand applies as usual, and the run is scored with its final values.
- **Readout:** with breeding on, the readout adds `Run: <n>` and `Best: <frames> frames`.
- **Persistence:** the breeder state, the breed flag, and the live run's genome and frame count are saved in `localStorage` every 500 frames, and the flag again whenever it changes.
  - On load with the flag set, breeding resumes from `breeder.next()`.
  - On load, a saved live run is recorded as ended at its saved frame count. That count is a lower bound, never an overstatement.
  - `loadBreeding(storage)` and `saveBreeding(storage, data)` take a function returning the storage, and call it inside try/catch, because merely reading `localStorage` throws when site data is blocked. With no storage, breeding works for the session.
- **Reset to defaults:** clears the saved state along with the settings.

A run that never dies keeps running, so the page settles once it finds a lasting ecosystem.

## Testing

TDD, with Deno tests on the pure breeding code. Seeded values stay distinct from every default and bound:

- **`repair`:**
  - Arbitrary out-of-range genomes come back inside every bound.
  - The results satisfy start + bite < repro < max energy.
  - Move energy stays fractional.
- **Scoring:** a false start weighs less than a lasting run, and pinned time cuts the score.
- **`Breeder`:**
  - `record` keeps at most 8 genomes, best first.
  - `next()` replays on every third run.
  - A child satisfies the invariants.
  - An empty pool returns the current settings.
  - The state round-trips through JSON.
- **App** (`tests/smoke.js`, headless Chrome):
  - Turning breeding on and forcing an extinction starts a new run.
  - The new run's gene inputs satisfy the invariants.
  - The readout shows a run count.
  - Reset clears the saved state.

## Out of scope

- Scoring colour movement. It would need a GPU hue reduction; the diet hue bounds guard it instead.
- Per-organism evolution of the energy and speed genes.
- Breeding capacities or rendering settings.
