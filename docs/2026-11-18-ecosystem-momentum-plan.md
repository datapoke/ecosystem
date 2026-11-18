# Momentum Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Consumers move with momentum under a force limit, their mass is lean mass from size plus stored energy, and their energy values scale with lean mass.

**Architecture:** Task 1 moves energy capacity onto the individual (max energy from size², the other energy values as shares of it). Task 2 replaces heading and speed with a velocity driven by one force-limited steering step, and charges energy for work and rest. Task 3 discards a breeding state saved under the old model.

**Tech Stack:** One-file WebGPU page (`ecosystem.html`, WGSL in template strings), Deno tests on a real GPU device.

**Spec:** `docs/2026-11-18-ecosystem-momentum-design.md`

## Global Constraints

- Run from `ecosystem/`: `deno test --allow-read tests/`, then `deno lint tests/`. Baseline: 101 passed, 0 failed.
- The repo is git, at `ddabf53`. Never `git checkout --` or `git stash`. Implementers do not commit; main Claude commits after the review gauntlet, when Chris says so.
- Test values differ from every default and fallback.
- One frame is one time step. Thrust is multiplied by `screen_factor` (as speed is today); drag is not. The work cost is divided by `screen_factor²`.
- No compat: a setting whose meaning changes gets a new id; no migrator, alias or shim.
- Inline comments: one line, 80 columns, describing what the code is.
- `tests/smoke.js` (run by hand in Chrome) uses setting names: update it in the task that renames them.

## Review Focus

1. **A minimum-size consumer** (size 0.1, lean mass 0.01) has drag ÷ mass of 25. Explicit drag (`v − c v / m`) diverges there. The velocity step uses implicit drag, `v ← (v + f / m) / (1 + c / m)`, which is stable at any mass. Pinned in Task 2.
2. **A hunter exactly on its target** has a zero distance, so its direction to the target is 0/0. Guard it and never normalise a zero vector. Pinned in Task 2.
3. **A newborn smaller than its parent** starts with the start share of its own max energy, not its parent's. Pinned in Task 1.
4. **Steering across the world edge** uses `wrap_delta`, as today. The rewritten `wrap` test pins it in Task 2.
5. **A run saved before this change** is refused by `resumable`, because `Org`'s layout changes. The existing persist test covers this.

---

### Task 1: Energy capacity from size, energy values as shares

**Files:**
- Modify: `ecosystem.html` — `CONSUMER` (`:187-202`), `SPECIES` layout (`:122-128`), `repair` (`:300-322`), `speciesRows` (`:1202-1220`), `seedPopulation` (`:1240-1262`), consumer shader (`:952-1085`)
- Test: `tests/life.test.js`, `tests/breed.test.js`, `tests/sim.test.js`; update `tests/smoke.js`

**Interfaces:**
- Produces: these `CONSUMER` rows replace `MaxEnergy`, `Bite`, `StartEnergy` and `Repro`, all `unlocked: true`:

| suffix | label | def [animal, predator] | step | breed |
|---|---|---|---|---|
| `Capacity` | Capacity per lean mass | [500, 730] | — | [[150, 600], [200, 800]] |
| `BiteShare` | Bite (share of max energy) | [0.28, 0.34] | 0.01 | [[0.05, 0.6], [0.05, 0.6]] |
| `StartShare` | Starting energy (share) | [0.17, 0.11] | 0.01 | [[0.05, 0.5], [0.05, 0.5]] |
| `ReproShare` | Reproduction threshold (share) | [0.54, 0.47] | 0.01 | [[0.2, 0.95], [0.2, 0.95]] |

- Produces: `Species` fields `capacity`, `bite_share`, `start_share` and `repro_share` replace `start_energy`, `bite`, `max_energy` and `repro`.
- Produces: in WGSL, `fn lean_mass(o: Org) -> f32` (`o.size * o.size`) and `fn max_energy(s: u32, o: Org) -> f32` (`params.species[s].capacity * lean_mass(o)`). Every former read of `sp.max_energy`, `sp.bite`, `sp.start_energy` or `sp.repro` uses these: `fed`, the eat test, the bite, the repro test, the cost each parent pays (its own share), the newborn's energy (the start share of the newborn's own max energy), the slowing rule, and the spiral term.
- Produces: `repair` keeps `start + bite < repro ≤ 0.99`, with a gap of at least 0.01, in place of today's rules about max energy. Capacity is unconstrained.

- [ ] **Step 1: Write the failing tests**

```js
// life.test.js — SETTINGS replaces animalBite: 90, animalMaxEnergy: 260, animalRepro: 80 with:
//   animalCapacity: 16.25, animalBiteShare: 0.35, animalReproShare: 0.31, animalStartShare: 0.2
// The size-4 fixtures then keep max energy 260 (16.25 × 16), and the bite becomes 91 (from 90):
// the meal tests' expected gains change by 1, and the fed and hungry fixtures hold as they are.

Deno.test('energy: max energy and the bite scale with size squared', async () => {
	// Size 2: max 16.25 × 4 = 65, bite 0.35 × 65 = 22.75; energy 30 leaves a deficit of 35, so it eats.
	const small = animal([100, 100], { size: 2, max_size: 2, energy: 30 });
	const sim = await simWith(core, device, SETTINGS, [[plant([100.3, 100], { size: 2, max_size: 2 })], [small], []]);
	await run(device, sim, ['grid', 'plants', 'animals', 'commit']);
	assertAlmostEquals((await readOrgs(core, device, sim))[40].energy, 30 - 0.2 + 22.75, 1e-3);
});

// 'mate: … bear young …': each young asserts
assertAlmostEquals(y.energy, 0.2 * 16.25 * y.size * y.size, 1e-3);

// sim.test.js 'Params packs to the layout the GPU reads': the seeded settings use the four new ids.

// breed.test.js — replaces the max-energy repair test (lines 34-46)
Deno.test('repair: the starting and bite shares stay below the reproduction share, which stays below 1', () => {
	const v = core.repair(unlocking(ALL, { animalStartShare: 0.4, animalBiteShare: 0.5, animalReproShare: 0.6, predatorReproShare: 1.3 }));
	assert(v.animalStartShare + v.animalBiteShare < v.animalReproShare && v.animalReproShare <= 0.99, JSON.stringify(v));
	assert(v.predatorReproShare <= 0.99);
});
```

The `0.2` is the frame's move energy under Task 1; Task 2 replaces it with that frame's work and rest cost. The `genes` unlocked-list test swaps `MaxEnergy`, `Bite`, `StartEnergy` and `Repro` in `suffixes` for `Capacity`, `BiteShare`, `StartShare` and `ReproShare`. The `isValid` helper at `breed.test.js:9` checks shares.

- [ ] **Step 2: Run the tests and see them fail**

Run: `deno test --allow-read tests/`
Expected: FAIL. The new settings are `undefined` in `defaults()`, and the energy tests read the old fixed bite.

- [ ] **Step 3: Implement** the interfaces above. `seedPopulation` gives each consumer `start_share × capacity × z²`.

- [ ] **Step 4: Run the whole suite and see it pass**

Run: `deno test --allow-read tests/ && deno lint tests/`
Expected: PASS, no lint findings.

---

### Task 2: Momentum

**Files:**
- Modify: `ecosystem.html` — `ORG` layout (`:140-145`), `CONSUMER`, `SPECIES`, `speciesRows`, `seedPopulation`, `agent_child`, the consumer `main` from the focus block to the eat test (`:1008-1070`)
- Test: `tests/life.test.js`, `tests/breed.test.js`, `tests/render.test.js` (fixtures only); update `tests/smoke.js`

**Interfaces:**
- Consumes: `lean_mass`, `max_energy` and the share fields from Task 1.
- Produces: `ORG` replaces `['dir', 'f32'], ['speed', 'f32']` with `['vel', 'vec2f']` after `flee`. `Org` stays 80 bytes.
- Produces: these `CONSUMER` rows replace `Speed`, `MoveEnergy` and `TurnRadius`, all `unlocked: true`:

| suffix | label | def [animal, predator] | step | breed |
|---|---|---|---|---|
| `Thrust` | Thrust | [0.105, 0.125] | 0.001 | [[0.02, 0.5], [0.02, 0.5]] |
| `Drag` | Drag | [0.25, 0.25] | 0.01 | [[0.05, 1], [0.05, 1]] |
| `WorkCost` | Energy per unit of work | [1.13, 0.72] | 0.01 | [[0.1, 5], [0.1, 5]] |
| `RestCost` | Resting cost (per mass) | [0.033, 0.03] | 0.001 | [[0.005, 0.2], [0.005, 0.2]] |
| `FullMass` | Full mass (× lean) | [2, 2] | 0.1 | [[1, 4], [1, 4]] |

  These defaults meet the spec's tuning targets at size 1 and half energy, where mass is 1.5. Top speed is thrust ÷ drag: 0.42 for animals and 0.5 for predators. The time constant, mass ÷ drag, is 6 frames, so a consumer reaches 95% of top speed in 18 frames. At top speed it spends half its cost on rest (0.05 for animals, 0.045 for predators) and half on work.
- Produces: `Species` fields `thrust`, `drag`, `work_cost`, `rest_cost` and `full_mass` replace `speed`, `move_energy` and `turn_radius`. `turn_sign` stays, because the spiral roam uses it.
- Produces, in WGSL:
  - `fn mass(s: u32, o: Org) -> f32`: lean mass × (1 + (full − 1) × energy ÷ max energy). It is read once per frame, from the energy at the start of the frame.
  - `fn steer(v: vec2f, want: vec2f, m: f32, thrust: f32, drag: f32) -> vec2f`: the steering force, `m (want − v) + drag × want`, clamped to length `thrust`.
  - The velocity step: `o.vel = (o.vel + f / m) / (1.0 + drag / m)`.
  - The energy step: `o.energy -= work_cost × |f| × |o.vel| / s² + rest_cost × m`.
- Produces: `want` comes from the design's behaviour table:
  - **Top speed** is `thrust × s ÷ drag`.
  - **Cruise** is `top × min(1, 0.25 × max ÷ E)`.
  - **Arrival speed** is `min(cap, √(2 (thrust × s ÷ m) d))`. Its cap is cruise for food, and top speed for a partner beyond `KEEP`.
  - **Arrival** adds the target's `vel`, so prey gets matched.
  - **Within `KEEP`**, `want` is the partner's `vel`.
  - **Flee** is `flee × top`.
  - **Roaming** turns the velocity's heading by today's `wander` or `spiral` term and moves at cruise. At rest the heading starts from `rand(&r) × 2π`.
  - **The flee cancel case** uses the velocity's heading, or `rand(&r) × 2π` at rest.
- Deletes: `turn`, `reach` and the turning-circle rule. A hunter eats within 1 px after moving. `agent_child` and `seedPopulation` set no `dir` or `speed`, so newborns and seeds start at rest.

- [ ] **Step 1: Write the failing tests**

The `animal()` helper replaces `speed: 0, dir: 0` with `vel: [0, 0]`. `SNAP` goes away: from rest, the first frame's velocity points exactly along `want`. Existing tests read `heading(o.vel)` where they read `o.dir`, and the same assertions hold:
- the `fear` heading tests;
- `fear: fleeing animals veer …`;
- `partner: a fed female heads for a male …`;
- `wrap: steering and movement take the short way across the edges`;
- the `roam` twins test, which compares `vel`.

`partner: within keeping distance the animal takes its partner's heading` becomes "… its partner's velocity", and asserts `heading(o.vel) ≈ heading(partner.vel)`.

These get rewritten:
- **The `speed:` tests:**
  - Fleeing from rest: after one frame, `|vel| = min(thrust, m × top + drag × top) ÷ m ÷ (1 + drag ÷ m)`, computed in the test from its own settings.
  - `pace`: a held flee or partner chase reaches `|vel| ≥ 0.95 × top` within one interval.
- **The `turn:` tests** (`:280`, `:499`) and the turning-radius half of `rows:` (`:317`) are deleted.

New tests:

```js
// Settings shared by the momentum tests, distinct from the defaults.
const MOVE = { ...SETTINGS, animalThrust: 0.3, animalDrag: 0.5, animalWorkCost: 2, animalRestCost: 0.01, animalFullMass: 3 };

Deno.test('momentum: a heavier consumer of the same size gains speed more slowly', async () => {
	// Two mid-interval animals holding the same flee direction from rest, one nearly empty, one nearly full.
	// After 3 frames the light one is faster.
});

Deno.test('momentum: top speed under steady thrust is thrust ÷ drag, whatever the mass', async () => {
	// Held flee for 19 frames (one interval) at energies 0.1 and 0.9 of max: |vel| ≈ 0.3 / 0.5 within 1e-3.
});

Deno.test('momentum: a hunter comes to rest on a plant and eats it, from any heading, light or heavy', async () => {
	// For start velocities toward, away from and across the plant at top speed, and energies 0.1 and 0.6 of max:
	// within 300 frames the plant is dead. No retargeting: the plant is the only food.
});

Deno.test('momentum: a hunter starting on its plant eats it and stays finite', async () => {
	// Distance 0: after one frame the plant is dead and pos and vel are finite.
});

Deno.test('momentum: a predator catches an animal fleeing in a straight line', async () => {
	// Predator top speed 0.8, animal top speed 0.5, fear on: the animal dies within 400 frames.
});

Deno.test('energy: a consumer with no thrust spends rest cost × mass; one accelerating spends more', async () => {
	// Thrust 0: energy drops by exactly 0.01 × m in one frame. With thrust 0.3, fleeing from rest: by more.
});

Deno.test('momentum: no behaviour applies more steering force than thrust', async () => {
	// 24 animals across hunting, partnering, fleeing and both roam modes, 40 frames.
	// Per frame: f = m (v' − v) + drag × v', with m from that frame's starting energy; assert |f| ≤ thrust + 1e-4.
});

Deno.test('momentum: a consumer at the minimum size stays finite and under top speed', async () => {
	// Size 0.1, held flee, 60 frames: every |vel| ≤ top + 1e-4, no NaN.
});

Deno.test('defaults: a size-1 animal at half energy reaches 95% of top speed in one interval and spends about 0.1 a frame there', async () => {
	// core.defaults() with a test world (s = 1): held flee 19 frames, |vel| ≥ 0.95 × 0.42; mean cost over the
	// last 5 frames within 0.1 ± 0.02.
});
```

The bodies are left to the implementer. Each test seeds its own fixture with `simWith` and the helpers above. The `genes` unlocked-list test swaps `MoveEnergy`, `Speed` and `TurnRadius` in `suffixes` for `Thrust`, `Drag`, `WorkCost`, `RestCost` and `FullMass`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `deno test --allow-read tests/`
Expected: FAIL. `vel` is undefined, and the new settings are missing.

- [ ] **Step 3: Implement** the interfaces above. Every behaviour computes `want`. One block then calls `steer`, applies the velocity and energy steps, and moves. Nothing else writes `o.vel`.

- [ ] **Step 4: Run the whole suite and see it pass**

Run: `deno test --allow-read tests/ && deno lint tests/`
Expected: PASS, no lint findings.

---

### Task 3: A breeding state from before is discarded

**Files:**
- Modify: `ecosystem.html` — `loadBreeding` (`:444-453`), the breeding save (`:2045`), the App's load (`:1828`)
- Test: `tests/breed.test.js`

**Interfaces:**
- Produces: the saved breeding state carries `genes: GENES.map((g) => g.id)`. `loadBreeding(saved)` returns `null` unless `saved.genes` equals today's list. Its pre-lock upgrade branches then serve no state that can load, so delete them. When the store held a state and `loadBreeding` returns `null`, the App removes the key with `writeStore(storage, BREEDING_KEY, null)`.

- [ ] **Step 1: Write the failing tests**

```js
Deno.test('breeding: a state saved under another gene list is discarded', () => {
	assertEquals(core.loadBreeding({ breed: true, unlocked: [], breeder: { pool: [], runs: 3, best: 9 }, live: null }), null);
	const today = { genes: core.GENES.map((g) => g.id), breed: true, unlocked: ['radius'], breeder: { pool: [], runs: 3, best: 9 }, live: null };
	assertEquals(core.loadBreeding(today).breeder.runs, 3);
});
```

The existing `loadBreeding` upgrade tests for pre-lock and renamed states are deleted with the branches they cover.

- [ ] **Step 2: Run the tests and see them fail**

Run: `deno test --allow-read tests/breed.test.js`
Expected: FAIL. The state without `genes` is upgraded instead of discarded.

- [ ] **Step 3: Implement** the interfaces above.

- [ ] **Step 4: Run the whole suite and see it pass**

Run: `deno test --allow-read tests/ && deno lint tests/`
Expected: PASS, no lint findings.
