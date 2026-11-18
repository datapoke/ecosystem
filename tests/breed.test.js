import { assert, assertEquals } from 'jsr:@std/assert@1';
import { loadCore } from './harness.js';

const core = await loadCore();

const lcg = (seed) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const CONSUMERS = ['animal', 'predator'];
// Start + bite < repro, in the running model's energy settings; classic also keeps repro < max energy.
const invariant = (v) => CONSUMERS.every((p) => v.model === 'classic'
	? v[`${p}StartEnergy`] + v[`${p}Bite`] < v[`${p}Repro`] && v[`${p}Repro`] < v[`${p}MaxEnergy`]
	: v[`${p}StartShare`] + v[`${p}BiteShare`] < v[`${p}ReproShare`] && v[`${p}Thrust`] <= v[`${p}Drag`] * v.speedCap / core.PAGE_SCREEN_FACTOR + 1e-9);
const NUMERIC = core.GENES.filter((g) => g.breed);
const ALL = core.GENES.map((g) => g.id);
// Every gene of the running model within its breeding bounds.
const inBounds = (v) => NUMERIC.filter((g) => core.inModel(g, v.model ?? core.defaults().model))
	.every(({ id, breed: [lo, hi] }) => v[id] >= lo && v[id] <= hi);
const unlocking = (unlocked, extra = {}) => ({ ...core.defaults(), unlocked, ...extra });

Deno.test('genes: every setting but the breed flag; every plant, animal and predator setting starts unlocked', () => {
	assertEquals(ALL, core.SETTINGS.map((s) => s.id).filter((id) => id !== 'breed'));
	const suffixes = ['MaxAge', 'MoveEnergy', 'StartEnergy', 'Bite', 'MaxEnergy', 'Repro', 'Speed', 'TurnRadius',
		'Capacity', 'StartShare', 'BiteShare', 'ReproShare', 'FullMass', 'Thrust', 'Drag', 'RoamShare', 'WorkCost', 'RestCost',
		'HueMutation', 'HueTolerance', 'DietHue', 'SizeMutation', 'DietSize', 'Range'];
	const plants = ['MaxAge', 'AgeJitter', 'Growth', 'MateSize', 'Spread', 'Scatter', 'HueMutation', 'HueTolerance', 'SizeMutation', 'SizeTolerance']
		.map((s) => 'plant' + s);
	const expected = [...plants, ...CONSUMERS.flatMap((p) => suffixes.map((s) => p + s)), 'animalFear', 'predatorChase'];
	assertEquals(core.defaults().unlocked, expected);
	// Breeding reads only the running model's genes.
	const classic = ['MoveEnergy', 'StartEnergy', 'Bite', 'MaxEnergy', 'Repro', 'Speed', 'TurnRadius'];
	const notIn = (own) => (id) => !CONSUMERS.some((p) => own.some((s) => id === p + s));
	assertEquals(Object.keys(core.genome({ ...core.defaults(), radius: 41 })), expected.filter(notIn(classic)));
	const momentum = ['Capacity', 'StartShare', 'BiteShare', 'ReproShare', 'FullMass', 'Thrust', 'Drag', 'RoamShare', 'WorkCost', 'RestCost'];
	assertEquals(Object.keys(core.genome({ ...core.defaults(), model: 'classic' })), expected.filter(notIn(momentum)));
	assertEquals(Object.keys(core.genome(unlocking(['radius', 'stroke']))), ['radius', 'stroke']);
});

Deno.test('genes: every number has breeding bounds inside its own limits, holding its default', () => {
	for (const g of core.GENES) {
		if (g.options || typeof g.def === 'boolean') continue;
		const [lo, hi] = g.breed ?? [];
		assert(lo <= g.def && g.def <= hi, `${g.id}: ${g.def} outside ${g.breed}`);
		assert(lo >= (g.min ?? -Infinity) && hi <= (g.max ?? Infinity), `${g.id}: ${g.breed} outside its limits`);
	}
});

Deno.test('repair: out-of-range genes come back in bounds with start + bite < repro, a share within its breeding bound', () => {
	const v = core.repair({
		...core.defaults(), animalStartShare: 0.4, animalBiteShare: 0.5, animalReproShare: 0.6,
		animalRestCost: 0.0001, predatorRestCost: 0.0712, predatorWorkCost: 12, predatorMaxAge: 12000, predatorReproShare: 1.3, radius: 37,
	});
	assert(inBounds(v) && invariant(v), JSON.stringify(v));
	assertEquals(v.animalRestCost, 0.001);
	assertEquals(v.predatorRestCost, 0.071);
	assertEquals(v.predatorWorkCost, 10);
	assertEquals(v.predatorMaxAge, 10000);
	assertEquals(v.animalReproShare, 0.91);
	assertEquals(v.predatorReproShare, 0.95);
	assertEquals(v.radius, 37);
});

Deno.test('repair: any genome, however wild, satisfies every bound and invariant, in either model', () => {
	const random = lcg(11);
	for (const model of ['classic', 'e=m*a']) {
		for (let k = 0; k < 500; k++) {
			const wild = Object.fromEntries(NUMERIC.map(({ id, breed: [lo, hi] }) => [id, lo - (hi - lo) + 3 * (hi - lo) * random()]));
			const v = core.repair(unlocking(ALL, { ...wild, model }));
			assert(inBounds(v) && invariant(v), JSON.stringify(v));
		}
	}
});

Deno.test('repair: e=m*a top speed stays within the bred cap, thrust giving way before drag', () => {
	// A cap of 3 px a frame in the page's world, at screen factor 2: thrust ÷ drag ≤ 1.5.
	assertEquals(core.PAGE_SCREEN_FACTOR, 2);
	const fast = { animalThrust: 0.8, animalDrag: 0.2, speedCap: 3 };
	const cut = core.repair(unlocking(['animalThrust', 'animalDrag'], fast));
	assertEquals([cut.animalThrust, cut.animalDrag], [0.3, 0.2]);
	const raised = core.repair(unlocking(['animalDrag'], fast));
	assertEquals([raised.animalThrust, raised.animalDrag], [0.8, 0.534]);
	assertEquals(core.repair(unlocking([], fast)).animalThrust, 0.8);
});

Deno.test('repair: a classic max energy raised above a locked threshold stays within its own bound', () => {
	const bound = core.GENES.find((g) => g.id === 'animalMaxEnergy').breed[1];
	const v = core.repair(unlocking(['animalMaxEnergy'], { model: 'classic', animalRepro: bound, animalMaxEnergy: 500 }));
	assert(v.animalMaxEnergy <= bound, `${v.animalMaxEnergy}`);
});

const run = (frames, pinned = 0) => ({ frames, pinned });

Deno.test('score: frames lasted, cut by pinned time, false starts weighing a quarter', () => {
	assertEquals(core.score([run(40000)]), 40000);
	assertEquals(core.score([run(40000, 0.25)]), 30000);
	assertEquals(core.score([run(40000), run(2000)]), (40000 + 0.25 * 2000) / 1.25);
	assertEquals(core.score([]), 0);
});

Deno.test('breeder: an empty pool returns the current settings', () => {
	const values = { ...core.defaults(), animalBiteShare: 0.23 };
	assertEquals(new core.Breeder(undefined, lcg(5)).next(values), values);
});

Deno.test('breeder: keeps the best eight genomes, best first, and the longest run ever', () => {
	const b = new core.Breeder(undefined, lcg(3));
	for (let k = 0; k < 12; k++) b.record({ ...core.defaults(), animalBiteShare: (60 + k) / 200 }, run(10000 * (k + 1)));
	assertEquals(b.pool.map((e) => e.genome.animalBiteShare), [71, 70, 69, 68, 67, 66, 65, 64].map((x) => x / 200));
	assertEquals(b.best, 120000);
	b.record({ ...core.defaults(), animalBiteShare: 0.25 }, run(130000, 0.5));
	assertEquals(b.best, 130000);
});

Deno.test('breeder: runs of one genome merge, whatever the non-gene settings were', () => {
	const b = new core.Breeder(undefined, lcg(4));
	const v = { ...core.defaults(), animalBiteShare: 0.19 };
	b.record(v, run(9000));
	b.record({ ...v, radius: 99, exposure: 2.5 }, run(3000));
	assertEquals(b.pool.length, 1);
	assertEquals(b.pool[0].runs, [run(9000), run(3000)]);
	assertEquals(Object.keys(b.pool[0].genome), Object.keys(core.genome(core.defaults())));
});

Deno.test('breeder: every third run replays the least-run top genome; the others are repaired children', () => {
	const b = new core.Breeder(undefined, lcg(9));
	const base = { ...core.defaults(), radius: 41 };
	b.record({ ...base, animalBiteShare: 0.27 }, run(50000));
	b.record({ ...base, animalBiteShare: 0.27 }, run(50000));
	b.record({ ...base, animalBiteShare: 0.29 }, run(40000));
	const picks = [b.next(base), b.next(base), b.next(base)];
	assertEquals(core.genome(picks[2]), core.genome(core.repair({ ...base, ...b.pool[1].genome })));
	for (const p of picks) assert(p.radius === 41 && inBounds(p) && invariant(p), JSON.stringify(p));
	assertEquals(b.runs, 3);
});

Deno.test('breeder: children of parents at opposite bounds stay in bounds and keep the invariants', () => {
	const low = core.repair({ ...core.defaults(), ...Object.fromEntries(NUMERIC.map(({ id, breed: [lo] }) => [id, lo])) });
	const high = core.repair({ ...core.defaults(), ...Object.fromEntries(NUMERIC.map(({ id, breed: [, hi] }) => [id, hi])) });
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
	b.record({ ...core.defaults(), animalHueTolerance: 17 }, run(33000, 0.1));
	b.next(core.defaults());
	const copy = new core.Breeder(JSON.parse(JSON.stringify(b.state)), lcg(6));
	assertEquals(copy.state, b.state);
});

Deno.test('storage: data saves and loads by key, null removes it, and storage that throws is no storage', () => {
	const items = new Map();
	const storage = () => ({
		getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, v), removeItem: (k) => items.delete(k),
	});
	assertEquals(core.readStore(storage, 'k1'), null);
	core.writeStore(storage, 'k1', { runs: 4 });
	core.writeStore(storage, 'k2', { runs: 9 });
	assertEquals(core.readStore(storage, 'k1'), { runs: 4 });
	core.writeStore(storage, 'k1', null);
	assertEquals([...items.keys()], ['k2']);
	const blocked = () => { throw new DOMException('denied', 'SecurityError'); };
	assertEquals(core.readStore(blocked, 'k2'), null);
	core.writeStore(blocked, 'k2', { runs: 4 });
});

Deno.test('breeder: a replay is repaired, even of a hand-edited genome outside the bounds', () => {
	const b = new core.Breeder(undefined, lcg(8));
	b.record({ ...core.defaults(), animalMaxAge: 5000, predatorReproShare: 5 }, run(80000));
	const picks = [b.next(core.defaults()), b.next(core.defaults()), b.next(core.defaults())];
	assert(inBounds(picks[2]) && invariant(picks[2]), JSON.stringify(picks[2]));
});

Deno.test('breeder: a child takes some genes from the second parent alone', () => {
	const genes = NUMERIC.filter(({ id }) => core.defaults().unlocked.includes(id));
	const mid = (f) => core.repair({ ...core.defaults(), ...Object.fromEntries(genes.map(({ id, breed: [lo, hi] }) => [id, lo + f * (hi - lo)])) });
	const [a, b] = [mid(0.25), mid(0.75)];
	const c = new core.Breeder(undefined, lcg(13)).child(a, b, genes);
	assert(genes.some(({ id }) => c[id] === b[id]), JSON.stringify(c));
});

Deno.test('breeder: spawn breeds a new genome without recording a run, from the current settings when the pool is empty', () => {
	const b = new core.Breeder(undefined, lcg(17));
	const v = { ...core.defaults(), animalBiteShare: 0.23, radius: 41 };
	const first = b.spawn(v);
	assert(JSON.stringify(core.genome(first)) !== JSON.stringify(core.genome(v)), 'spawn kept the genome');
	assert(first.radius === 41 && inBounds(first) && invariant(first), JSON.stringify(first));
	assertEquals([b.pool.length, b.runs], [0, 1]);
	b.record(v, run(20000));
	b.runs = 2;
	const second = b.spawn(v);
	assert(JSON.stringify(core.genome(second)) !== JSON.stringify(b.pool[0].genome), 'spawn replayed on a third run');
	assertEquals(b.runs, 3);
});

Deno.test('repair: the default settings already lie inside every gene bound', () => {
	const d = unlocking(ALL);
	assertEquals(core.repair(d), d);
});

Deno.test('breeder: a bred run changes only the unlocked settings, whole numbers staying whole', () => {
	const b = new core.Breeder(undefined, lcg(23));
	const v = unlocking(['radius', 'searchBudget', 'stroke'], { animalBiteShare: 0.23 });
	const seen = { radius: new Set(), searchBudget: new Set(), stroke: new Set() };
	for (let k = 0; k < 60; k++) {
		const c = b.spawn(v);
		for (const s of core.SETTINGS) if (!(s.id in seen)) assertEquals(c[s.id], v[s.id], s.id);
		assert(Number.isInteger(c.searchBudget) && inBounds(c), JSON.stringify(c));
		for (const id in seen) seen[id].add(c[id]);
	}
	assertEquals([...seen.stroke].sort(), ['dots', 'segments']);
	assert(seen.radius.size > 5 && seen.searchBudget.size > 1, JSON.stringify([...seen.radius, ...seen.searchBudget]));
});

Deno.test('breeder: a replay of a genome bred under other locks leaves the locked settings alone', () => {
	const b = new core.Breeder(undefined, lcg(31));
	b.record(unlocking(ALL, { radius: 200, animalBiteShare: 0.27 }), run(90000));
	const v = unlocking(['animalBiteShare'], { radius: 55 });
	const picks = [b.next(v), b.next(v), b.next(v)];
	assertEquals(picks.map((p) => p.radius), [55, 55, 55]);
	assertEquals(picks[2].animalBiteShare, 0.27);
});

Deno.test('repair: a locked energy share holds, and the unlocked ones give way to keep start + bite < repro', () => {
	const repro = core.repair(unlocking(['animalStartShare', 'animalBiteShare'],
		{ animalStartShare: 0.4, animalBiteShare: 0.5, animalReproShare: 0.6 }));
	assertEquals(repro.animalReproShare, 0.6);
	assert(inBounds(repro) && invariant(repro), JSON.stringify(repro));
	const full = core.repair(unlocking(['animalStartShare', 'animalBiteShare', 'animalReproShare'],
		{ animalStartShare: 0.5, animalBiteShare: 0.6, animalReproShare: 0.4 }));
	assert(inBounds(full) && invariant(full), JSON.stringify(full));
	const locked = { animalStartShare: 0.4, animalBiteShare: 0.5, animalReproShare: 0.6 };
	assertEquals(core.repair(unlocking([], locked)), unlocking([], locked));
});

Deno.test('known: saved settings keep only today\'s ids, and a setting since renamed is not carried over', () => {
	const saved = { radius: 41, hueMutation: 12, plantSeeds: 3, unlocked: ['plantSeeds', 'hueMutation', 'radius'] };
	assertEquals(core.known(saved), { radius: 41, unlocked: ['radius'] });
	assertEquals(core.known(core.defaults()), core.defaults());
});

Deno.test('storage: a breeding state saved under another gene list is discarded', () => {
	const breeder = { pool: [], runs: 3, best: 9 };
	const today = { genes: ALL, breed: true, unlocked: ['radius'], breeder, live: null };
	assertEquals(core.loadBreeding({ ...today, genes: undefined }), null);
	assertEquals(core.loadBreeding({ ...today, genes: ALL.slice(1) }), null);
	assertEquals(core.loadBreeding(today), today);
	assertEquals(core.loadBreeding(null), null);
});

Deno.test('storage: each model keeps its own run, breeding and presets', () => {
	const [classic, momentum] = ['classic', 'e=m*a'].map(core.storageKeys);
	for (const key of ['run', 'breeding', 'presets']) assert(classic[key] !== momentum[key], key);
	assertEquals(classic, { run: 'classic', breeding: 'ecosystem.breeding.classic', presets: 'ecosystem.presets.classic' });
});

Deno.test('genes: breeding may raise any max age to 10,000', () => {
	const caps = ['plantMaxAge', 'animalMaxAge', 'predatorMaxAge'].map((id) => core.GENES.find((g) => g.id === id).breed[1]);
	assertEquals(caps, [10000, 10000, 10000]);
});
