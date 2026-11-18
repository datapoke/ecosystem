# Ecosystem Breeding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The page breeds its own ecology settings across runs, scoring each run by how long it lasted, so it evolves toward a run that lasts.

**Architecture:** Gene bounds go on the existing `SETTINGS` rows as `breed: [lo, hi]`. A new breeding section in the core module holds pure functions and a `Breeder` class: `repair`, `score`, `genome`, the breeder itself, and the storage helpers. The `App` restarts on either consumer's extinction, samples the census, records each ended run and applies the bred genome.

**Tech Stack:** Vanilla JS in the single file `ecosystem.html`'s `<script type="module" id="core">`; Deno tests (`jsr:@std/assert@1`); headless Chrome smoke test over CDP.

**Spec:** `docs/2026-10-12-ecosystem-breeding-design.md`

## Global Constraints

- **Project root:** `~/Documents/Projects/docker-images/ecosystem/`. It is not a git repository, so there are no commit steps. Before editing `ecosystem.html` or `tests/smoke.js`, copy it to `/private/tmp/claude-501/-Users-chris-Documents-DN-Projects-dndocker/083a699a-4245-4562-8382-ffa5cfa11603/scratchpad/ledger/`.
- **Gates**, all run from the project root: `deno test --allow-read tests/` and `deno lint tests/` must pass, and `deno run -A tests/smoke.js` must print only `ok` lines.
- **Genes:** the 18 consumer settings plus `hueMutation`, `mateHue` and `foodHueOffset`, with the bounds in the spec's gene table. No other setting breeds.
- **Invariants:** start + bite < repro < max energy for each consumer, and every gene inside its bounds.
- **Numbers:**
  - false start: under 6,000 frames, weight 0.25;
  - pool: 8 genomes;
  - replay: every third run;
  - census sample: every 500 frames;
  - pinned: 97% of capacity;
  - mutation: probability 0.3 per gene, Gaussian σ of 10% of the gene's range;
  - rounding: two decimals.
- **Storage key:** `ecosystem.breeding`. Storage access sits in try/catch and is the only place an error is swallowed.
- **Defaults stay as they are.** The consumer refactor must keep every id and default unchanged; the existing settings tests prove it.
- **Comments** describe what the code is, in one line at most, and never the history.

## Review Focus

1. **Storage throws** (private window, blocked site data): breeding must keep working for the session. Task 2 tests `loadBreeding` and `saveBreeding` with a storage getter that throws.
2. **Reload mid-run:** the live run is recorded, not lost. Task 3's smoke check reloads after 600 frames and finds a recorded run of at least 500 frames.
3. **A hand edit of a non-gene setting** (say, radius) between runs must not split one genome into two pool entries. Task 2 tests that `record` merges them.
4. **Children of parents at opposite bounds:** blend extrapolation plus noise must still land in bounds and satisfy the invariants. Task 2 tests 500 children of extreme parents.
5. **Reset to defaults while breeding:** the pool is cleared and breeding turns off. Task 3's smoke check reads storage after reset.

---

### Task 1: Gene bounds on the settings, and `repair`

**Files:**
- Modify: `ecosystem.html`: the `CONSUMER` table and `consumer()` (about lines 151–166), the three evolution rows in `SETTINGS` (about lines 186–188), and a new `// ---- breeding` section after `changeEffect` (about line 223).
- Test: create `tests/breed.test.js`.

**Interfaces:**
- Produces:
  - `export const GENES`: the `SETTINGS` rows that have `breed: [lo, hi]`, in panel order;
  - `export function repair(values)`: returns new values, with non-genes untouched;
  - `export function genome(values)`: returns an object with exactly the gene ids, in `GENES` order.

- [ ] **Step 1: Write the failing tests**

Create `tests/breed.test.js`:

```js
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { loadCore } from './harness.js';

const core = await loadCore();

const lcg = (seed) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const CONSUMERS = ['animal', 'predator'];
const invariant = (v) => CONSUMERS.every((p) =>
	v[`${p}StartEnergy`] + v[`${p}Bite`] < v[`${p}Repro`] && v[`${p}Repro`] < v[`${p}MaxEnergy`]);
const inBounds = (v) => core.GENES.every(({ id, breed: [lo, hi] }) => v[id] >= lo && v[id] <= hi);

Deno.test('genes: the consumer ecology settings and the three hue settings breed, nothing else', () => {
	const suffixes = ['MaxAge', 'MoveEnergy', 'StartEnergy', 'Bite', 'MaxEnergy', 'Repro', 'Speed', 'DietSize', 'DietHue'];
	const expected = [...CONSUMERS.flatMap((p) => suffixes.map((s) => p + s)), 'hueMutation', 'mateHue', 'foodHueOffset'];
	assertEquals(core.GENES.map((g) => g.id), expected);
	assertEquals(Object.keys(core.genome({ ...core.defaults(), radius: 41 })), expected);
});

Deno.test('repair: out-of-range genes come back in bounds with start + bite < repro < max energy', () => {
	const v = core.repair({
		...core.defaults(), animalStartEnergy: 140, animalBite: 190, animalMaxEnergy: 160, animalRepro: 999,
		animalMoveEnergy: 0.001, predatorMoveEnergy: 0.0712, predatorSpeed: 9, predatorMaxAge: 5000, predatorRepro: 3, radius: 37,
	});
	assert(inBounds(v) && invariant(v), JSON.stringify(v));
	assertEquals(v.animalMoveEnergy, 0.05);
	assertEquals(v.predatorMoveEnergy, 0.07);
	assertEquals(v.predatorSpeed, 2);
	assertEquals(v.predatorMaxAge, 600);
	assertEquals(v.animalMaxEnergy, 350);
	assertEquals(v.animalRepro, 349);
	assertEquals(v.predatorRepro, v.predatorStartEnergy + v.predatorBite + 1);
	assertEquals(v.radius, 37);
});

Deno.test('repair: any genome, however wild, satisfies every bound and invariant', () => {
	const random = lcg(11);
	for (let k = 0; k < 500; k++) {
		const wild = Object.fromEntries(core.GENES.map(({ id, breed: [lo, hi] }) => [id, lo - (hi - lo) + 3 * (hi - lo) * random()]));
		const v = core.repair({ ...core.defaults(), ...wild });
		assert(inBounds(v) && invariant(v), JSON.stringify(v));
	}
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `deno test --allow-read tests/breed.test.js`
Expected: FAIL. `core.GENES` is undefined (`Cannot read properties of undefined (reading 'map')`).

- [ ] **Step 3: Implement**

Replace the `CONSUMER` table and `consumer()` with one row object per setting. Each row carries the defaults and breed bounds per species, animal first; the defaults are unchanged:

```js
/** The settings animals and predators share: defaults and breeding bounds per species, animal first. */
const CONSUMER = [
	{ suffix: 'MaxAge', label: 'Max age', def: [200, 300], min: 1, breed: [[100, 400], [150, 600]] },
	{ suffix: 'MoveEnergy', label: 'Move energy', def: [0.1, 0.15], min: 0, step: 0.01, breed: [[0.05, 0.3], [0.05, 0.3]] },
	{ suffix: 'StartEnergy', label: 'Starting energy', def: [50, 75], min: 1, breed: [[20, 150], [30, 200]] },
	{ suffix: 'Bite', label: 'Bite', def: [100, 150], min: 1, breed: [[50, 200], [50, 250]] },
	{ suffix: 'MaxEnergy', label: 'Max energy', def: [300, 450], min: 1, breed: [[150, 600], [200, 800]] },
	{ suffix: 'Repro', label: 'Reproduction threshold', def: [200, 300], min: 1, breed: [[70, 600], [80, 800]] },
	{ suffix: 'Speed', label: 'Speed', def: [0.5, 1], min: 0, step: 0.1, breed: [[0.3, 1.5], [0.5, 2]] },
	{ suffix: 'DietSize', label: 'Diet size tolerance', def: [0.25, 0.25], min: 0, step: 0.01, breed: [[0.1, 0.5], [0.1, 0.5]] },
	{ suffix: 'DietHue', label: 'Diet hue width (°)', def: [20, 2], min: 0, breed: [[10, 45], [1, 10]] },
];

const consumer = (prefix, group, k) => CONSUMER.map(({ suffix, def, breed, ...rest }) => ({
	...rest, id: prefix + suffix, group, def: def[k], breed: breed[k],
}));
```

Add `breed` bounds to the three evolution rows:

```js
	{ id: 'hueMutation', group: 'Evolution', label: 'Hue mutation (°)', def: 5, min: 0, breed: [3, 30] },
	{ id: 'mateHue', group: 'Evolution', label: 'Mate hue tolerance (°)', def: 10, min: 0, breed: [5, 30] },
	{ id: 'foodHueOffset', group: 'Evolution', label: 'Food hue offset (°)', def: 120, min: 0, max: 180, breed: [90, 180] },
```

Add the breeding section after `changeEffect`:

```js
// ---------------------------------------------------------------- breeding

/** The settings a run's genome holds, in panel order. */
export const GENES = SETTINGS.filter((s) => s.breed);

const round2 = (x) => Math.round(x * 100) / 100;

/** Just the genes of `values`. */
export function genome(values) {
	return Object.fromEntries(GENES.map(({ id }) => [id, values[id]]));
}

/** `values` with every gene in bounds and start + bite < repro < max energy for each consumer. */
export function repair(values) {
	const v = { ...values };
	for (const { id, breed: [lo, hi] } of GENES) v[id] = round2(Math.min(hi, Math.max(lo, v[id])));
	for (const p of ['animal', 'predator']) {
		const meal = v[`${p}StartEnergy`] + v[`${p}Bite`];
		v[`${p}MaxEnergy`] = Math.max(v[`${p}MaxEnergy`], round2(meal + 20));
		v[`${p}Repro`] = Math.min(v[`${p}MaxEnergy`] - 1, Math.max(round2(meal + 1), v[`${p}Repro`]));
	}
	return v;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `deno test --allow-read tests/`
Expected: every test passes, including the existing `settings.test.js` reset test, which proves every default is unchanged.

---

### Task 2: Scoring, the `Breeder`, and the storage helpers

**Files:**
- Modify: `ecosystem.html`, in the breeding section from Task 1.
- Test: `tests/breed.test.js`.

**Interfaces:**
- Consumes: `GENES`, `genome(values)` and `repair(values)` from Task 1.
- Produces:
  - `export function score(runs)`: `runs` is an array of `{ frames, pinned }`; returns a number.
  - `export class Breeder`:
    - `constructor(state = { pool: [], runs: 0, best: 0 }, random = Math.random)`;
    - `record(values, { frames, pinned })`;
    - `next(values)`: returns full settings values;
    - fields `pool` (an array of `{ genome, runs, score }`, best first), `runs` and `best`;
    - getter `state`.
  - `export function loadBreeding(storage)`: `storage` is a `() => Storage`; returns the parsed state or `null`.
  - `export function saveBreeding(storage, data)`: `data === null` removes the key.

- [ ] **Step 1: Write the failing tests**

Append to `tests/breed.test.js`:

```js
const run = (frames, pinned = 0) => ({ frames, pinned });

Deno.test('score: frames lasted, cut by pinned time, false starts weighing a quarter', () => {
	assertEquals(core.score([run(40000)]), 40000);
	assertEquals(core.score([run(40000, 0.25)]), 30000);
	assertEquals(core.score([run(40000), run(2000)]), (40000 + 0.25 * 2000) / 1.25);
	assertEquals(core.score([]), 0);
});

Deno.test('breeder: an empty pool returns the current settings', () => {
	const values = { ...core.defaults(), animalBite: 123 };
	assertEquals(new core.Breeder(undefined, lcg(5)).next(values), values);
});

Deno.test('breeder: keeps the best eight genomes, best first, and the longest run ever', () => {
	const b = new core.Breeder(undefined, lcg(3));
	for (let k = 0; k < 12; k++) b.record({ ...core.defaults(), animalBite: 60 + k }, run(10000 * (k + 1)));
	assertEquals(b.pool.map((e) => e.genome.animalBite), [71, 70, 69, 68, 67, 66, 65, 64]);
	assertEquals(b.best, 120000);
	b.record({ ...core.defaults(), animalBite: 55 }, run(130000, 0.5));
	assertEquals(b.best, 130000);
});

Deno.test('breeder: runs of one genome merge, whatever the non-gene settings were', () => {
	const b = new core.Breeder(undefined, lcg(4));
	const v = { ...core.defaults(), animalBite: 91 };
	b.record(v, run(9000));
	b.record({ ...v, radius: 99, exposure: 2.5 }, run(3000));
	assertEquals(b.pool.length, 1);
	assertEquals(b.pool[0].runs, [run(9000), run(3000)]);
	assertEquals(Object.keys(b.pool[0].genome), core.GENES.map((g) => g.id));
});

Deno.test('breeder: every third run replays the least-run top genome; the others are repaired children', () => {
	const b = new core.Breeder(undefined, lcg(9));
	const base = { ...core.defaults(), radius: 41 };
	b.record({ ...base, animalBite: 77 }, run(50000));
	b.record({ ...base, animalBite: 77 }, run(50000));
	b.record({ ...base, animalBite: 88 }, run(40000));
	const picks = [b.next(base), b.next(base), b.next(base)];
	assertEquals(core.genome(picks[2]), b.pool[1].genome);
	for (const p of picks) assert(p.radius === 41 && inBounds(p) && invariant(p), JSON.stringify(p));
	assertEquals(b.runs, 3);
});

Deno.test('breeder: children of parents at opposite bounds stay in bounds and keep the invariants', () => {
	const low = core.repair(Object.fromEntries(core.GENES.map(({ id, breed: [lo] }) => [id, lo])));
	const high = core.repair(Object.fromEntries(core.GENES.map(({ id, breed: [, hi] }) => [id, hi])));
	const b = new core.Breeder(undefined, lcg(21));
	b.record({ ...core.defaults(), ...low }, run(70000));
	b.record({ ...core.defaults(), ...high }, run(60000));
	let changed = 0;
	for (let k = 0; k < 500; k++) {
		const c = b.next(core.defaults());
		assert(inBounds(c) && invariant(c), JSON.stringify(c));
		if (JSON.stringify(core.genome(c)) !== JSON.stringify(b.pool[0].genome)) changed++;
	}
	assert(changed > 250, `only ${changed} of 500 bred runs differed from the best genome`);
});

Deno.test('breeder: the state round-trips through JSON', () => {
	const b = new core.Breeder(undefined, lcg(6));
	b.record({ ...core.defaults(), mateHue: 17 }, run(33000, 0.1));
	b.next(core.defaults());
	const copy = new core.Breeder(JSON.parse(JSON.stringify(b.state)), lcg(6));
	assertEquals(copy.state, b.state);
});

Deno.test('storage: state saves and loads, null removes it, and storage that throws is no storage', () => {
	const items = new Map();
	const storage = () => ({
		getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, v), removeItem: (k) => items.delete(k),
	});
	assertEquals(core.loadBreeding(storage), null);
	core.saveBreeding(storage, { runs: 4 });
	assertEquals(core.loadBreeding(storage), { runs: 4 });
	core.saveBreeding(storage, null);
	assertEquals(items.size, 0);
	const blocked = () => { throw new DOMException('denied', 'SecurityError'); };
	assertEquals(core.loadBreeding(blocked), null);
	core.saveBreeding(blocked, { runs: 4 });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `deno test --allow-read tests/breed.test.js`
Expected: the Task 1 tests pass. The new ones fail with `core.score is not a function` or `core.Breeder is not a constructor`.

- [ ] **Step 3: Implement**

Append to the breeding section:

```js
const FALSE_START = 6000;
const POOL = 8;
const REPLAY_EVERY = 3;
const BREEDING_KEY = 'ecosystem.breeding';

/** Mean of frames × (1 − pinned) over `runs`, with false starts weighing a quarter. */
export function score(runs) {
	let total = 0, weight = 0;
	for (const { frames, pinned } of runs) {
		const w = frames < FALSE_START ? 0.25 : 1;
		total += w * frames * (1 - pinned);
		weight += w;
	}
	return weight ? total / weight : 0;
}

const gaussian = (random) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

/** The best genomes so far, their runs, and the genome for the next run. */
export class Breeder {
	constructor(state = { pool: [], runs: 0, best: 0 }, random = Math.random) {
		Object.assign(this, state, { random });
	}

	get state() {
		return { pool: this.pool, runs: this.runs, best: this.best };
	}

	/** Add an ended run to its genome's entry and keep the best `POOL` entries. */
	record(values, run) {
		const g = genome(values);
		const key = JSON.stringify(g);
		let entry = this.pool.find((e) => JSON.stringify(e.genome) === key);
		if (!entry) this.pool.push(entry = { genome: g, runs: [] });
		entry.runs.push(run);
		entry.score = score(entry.runs);
		this.pool.sort((a, b) => b.score - a.score);
		this.pool.length = Math.min(this.pool.length, POOL);
		this.best = Math.max(this.best, run.frames);
	}

	/** `values` with the next run's genes: a replay every third run, otherwise a repaired child. */
	next(values) {
		if (!this.pool.length) return values;
		this.runs++;
		if (this.runs % REPLAY_EVERY === 0) {
			const replay = this.pool.slice(0, 4).reduce((a, b) => b.runs.length < a.runs.length ? b : a);
			return { ...values, ...replay.genome };
		}
		return repair({ ...values, ...this.child(this.pick(), this.pick()) });
	}

	pick() {
		const one = () => this.pool[Math.floor(this.random() * this.pool.length)];
		const [x, y] = [one(), one()];
		return (x.score >= y.score ? x : y).genome;
	}

	child(a, b) {
		const c = {};
		for (const { id, breed: [lo, hi] } of GENES) {
			c[id] = this.random() < 0.5 ? a[id] : a[id] + (1.5 * this.random() - 0.25) * (b[id] - a[id]);
			if (this.random() < 0.3) c[id] += 0.1 * (hi - lo) * gaussian(this.random);
		}
		return c;
	}
}

/** The saved breeding state, or null when there is none or `storage()` throws. */
export function loadBreeding(storage) {
	let raw;
	try {
		raw = storage().getItem(BREEDING_KEY);
	} catch {
		return null;
	}
	return raw === null ? null : JSON.parse(raw);
}

/** Save `data`, or remove it when null; without storage, breeding lasts the session. */
export function saveBreeding(storage, data) {
	try {
		if (data === null) storage().removeItem(BREEDING_KEY);
		else storage().setItem(BREEDING_KEY, JSON.stringify(data));
	} catch {
		// Storage is unavailable: blocked site data, a private window, or a full quota.
	}
}
```

`next()` counts runs only once the pool has an entry, so `runs` counts bred runs. The test `assertEquals(b.runs, 3)` pins that.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `deno test --allow-read tests/ && deno lint tests/`
Expected: every test passes and lint is clean.

---

### Task 3: The app breeds

**Files:**
- Modify: `ecosystem.html`:
  - `SETTINGS`: a new `breed` row before the Rendering rows;
  - `App`: `constructor`, `buildPanel` reset handler, `restart`, `counted`, and the new methods `sample`, `run`, `ended` and `save`;
  - `start()`'s dom object.
- Modify: `tests/smoke.js`.
- Modify: `docs/2026-10-12-ecosystem-breeding-design.md`: the Status line.

**Interfaces:**
- Consumes: `Breeder`, `genome`, `loadBreeding` and `saveBreeding` from Task 2.
- Produces: the page behaviour the spec's App section describes.

- [ ] **Step 1: Write the failing smoke checks**

In `tests/smoke.js`, add after the `set` helper:

```js
	const tick = (key) => page(`(() => { const i = document.getElementById('${key}'); i.checked = !i.checked; i.dispatchEvent(new Event('change')); })()`);
	const stored = () => page(`localStorage.getItem('ecosystem.breeding')`);
	const cycles = async () => Number((await readout()).match(/Cycles: (\d+)/)[1]);
```

Replace the line `check(errors.length === 0, ...)` and everything after it, up to the screenshot, with:

```js
	await tick('breed');
	await set('animalCap', 2);
	const bred = /Run: ([3-9]|\d\d)/;
	for (let k = 0; k < 90 && !bred.test(await readout()); k++) await sleep(500);
	check(bred.test(await readout()), `breeding starts bred runs as runs end: ${JSON.stringify(await readout())}`);
	const v = await page(`Object.fromEntries([...document.querySelectorAll('#settings input[type=number]')].map((i) => [i.id, Number(i.value)]))`);
	check(['animal', 'predator'].every((p) => v[`${p}StartEnergy`] + v[`${p}Bite`] < v[`${p}Repro`] && v[`${p}Repro`] < v[`${p}MaxEnergy`]),
		`a bred run keeps start + bite < repro < max energy: ${JSON.stringify(v)}`);
	await set('animalCap', 50000);
	for (let k = 0; k < 60 && await cycles() < 600; k++) await sleep(500);
	await send('Page.reload');
	await sleep(3000);
	const saved = JSON.parse(await stored());
	check(saved.live === null && saved.breeder.pool.some((e) => e.runs.some((r) => r.frames >= 500)),
		'a reload records the live run');
	await page(`document.getElementById('reset').click()`);
	check(await stored() === null && !(await page(`document.getElementById('breed').checked`)), 'reset clears breeding');
	check(errors.length === 0, `no exceptions ${errors.join('\n')}`);
```

Two animals can't breed, because there's no free slot, so each run ends within the animals' max age plus jitter, about 650 frames at the widest bred bounds. The loop waits up to 45 s for two runs to end.

- [ ] **Step 2: Run the smoke test to verify it fails**

Run: `deno run -A tests/smoke.js`
Expected: the first six checks print `ok`. Then it throws, because `#breed` does not exist (`Cannot read properties of null (reading 'checked')`).

- [ ] **Step 3: Implement**

Add the setting before the Rendering rows in `SETTINGS`:

```js
	{ id: 'breed', group: 'Breeding', label: 'Breed settings', def: false },
```

Add near `Census`:

```js
/** Frames between the census samples a breeding run is scored from. */
const SAMPLE_FRAMES = 500;
```

In `App`'s constructor, before `this.buildPanel()`:

```js
		const saved = loadBreeding(dom.storage);
		this.breeder = new Breeder(saved?.breeder);
		if (saved?.live) {
			this.breeder.record(saved.live.genome, saved.live.run);
			this.save(null);
		}
```

Replace the reset handler in `buildPanel`:

```js
		this.dom.reset.addEventListener('click', () => {
			this.breeder = new Breeder();
			saveBreeding(this.dom.storage, null);
			this.apply(defaults());
		});
```

Replace `restart()`, `counted()`, and add the new methods:

```js
	restart() {
		this.sim.restart(this.values, this.world);
		this.renderer.attach(this.sim);
		this.census.restarted();
		this.tally = { at: 0, samples: 0, pinned: 0 };
		if (this.values.breed) this.save(null);
	}
```

```js
	counted(counts) {
		if (!counts) return;
		if (counts[1] === 0 || counts[2] === 0) {
			this.ended();
			return;
		}
		if (this.values.breed && this.sim.frame >= this.tally.at + SAMPLE_FRAMES) this.sample(counts);
		const [plants, animals, predators] = counts;
		const breeding = this.values.breed
			? `\nRun: ${this.breeder.runs + 1}\nBest: ${Math.max(this.breeder.best, this.sim.frame)} frames` : '';
		this.dom.readout.textContent = `Cycles: ${this.sim.frame}\nPlants: ${plants}\nAnimals: ${animals}\nPredators: ${predators}${breeding}`;
	}

	/** Count a sample, and whether a consumer sat at its capacity, then save the live run. */
	sample(counts) {
		const t = this.tally;
		t.at = this.sim.frame;
		t.samples++;
		if (counts[1] >= 0.97 * this.values.animalCap || counts[2] >= 0.97 * this.values.predatorCap) t.pinned++;
		this.save({ genome: genome(this.values), run: this.run() });
	}

	run() {
		return { frames: this.sim.frame, pinned: this.tally.samples ? this.tally.pinned / this.tally.samples : 0 };
	}

	/** A consumer died out: score the run and breed the next one when breeding, then restart. */
	ended() {
		if (this.values.breed) {
			this.breeder.record(this.values, this.run());
			this.apply(this.breeder.next(this.values));
		}
		this.restart();
	}

	save(live) {
		saveBreeding(this.dom.storage, { breeder: this.breeder.state, live });
	}
```

In `start()`'s dom object, add the storage getter:

```js
		reset: $('reset'), restart: $('restart'), overlay: $('overlay'), storage: () => localStorage,
```

- [ ] **Step 4: Run every gate**

Run: `deno test --allow-read tests/ && deno lint tests/ && deno run -A tests/smoke.js`
Expected: every Deno test passes, lint is clean, and the smoke test prints `ok` for all ten checks.

- [ ] **Step 5: Record the result in the spec**

In `docs/2026-10-12-ecosystem-breeding-design.md`, replace the Status line with:

```markdown
**Status:** Design approved by Chris in chat on 2026-10-12 ("yes"), the spec approved ("go"), and implemented per `docs/2026-10-12-ecosystem-breeding-plan.md`.
```
