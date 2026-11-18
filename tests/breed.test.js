import { assert, assertEquals } from 'jsr:@std/assert@1';
import { loadCore } from './harness.js';

const core = await loadCore();

const lcg = (seed) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const CONSUMERS = ['animal', 'predator'];
const invariant = (v) => CONSUMERS.every((p) =>
	v[`${p}StartEnergy`] + v[`${p}Bite`] < v[`${p}Repro`] && v[`${p}Repro`] < v[`${p}MaxEnergy`]);
const NUMERIC = core.GENES.filter((g) => g.breed);
const ALL = core.GENES.map((g) => g.id);
const inBounds = (v) => NUMERIC.every(({ id, breed: [lo, hi] }) => v[id] >= lo && v[id] <= hi);
const unlocking = (unlocked, extra = {}) => ({ ...core.defaults(), unlocked, ...extra });

Deno.test('genes: every setting but the breed flag; every plant, animal and predator setting but size mutation starts unlocked', () => {
	assertEquals(ALL, core.SETTINGS.map((s) => s.id).filter((id) => id !== 'breed'));
	const suffixes = ['MaxAge', 'MoveEnergy', 'StartEnergy', 'Bite', 'MaxEnergy', 'Repro', 'Speed', 'HueMutation', 'HueTolerance', 'DietHue', 'DietSize', 'Range', 'TurnRadius'];
	const plants = ['MaxAge', 'AgeJitter', 'Growth', 'MateSize', 'Spread', 'Scatter', 'HueMutation', 'HueTolerance', 'SizeTolerance'].map((s) => 'plant' + s);
	const expected = [...plants, ...CONSUMERS.flatMap((p) => suffixes.map((s) => p + s)), 'animalFear', 'predatorChase'];
	assertEquals(core.defaults().unlocked, expected);
	assertEquals(Object.keys(core.genome({ ...core.defaults(), radius: 41 })), expected);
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

Deno.test('repair: out-of-range genes come back in bounds with start + bite < repro < max energy', () => {
	const v = core.repair({
		...core.defaults(), animalStartEnergy: 140, animalBite: 190, animalMaxEnergy: 160, animalRepro: 999,
		animalMoveEnergy: 0.001, predatorMoveEnergy: 0.0712, predatorSpeed: 9, predatorMaxAge: 12000, predatorRepro: 3, radius: 37,
	});
	assert(inBounds(v) && invariant(v), JSON.stringify(v));
	assertEquals(v.animalMoveEnergy, 0.05);
	assertEquals(v.predatorMoveEnergy, 0.07);
	assertEquals(v.predatorSpeed, 2);
	assertEquals(v.predatorMaxAge, 10000);
	assertEquals(v.animalMaxEnergy, 350);
	assertEquals(v.animalRepro, 349);
	assertEquals(v.predatorRepro, v.predatorStartEnergy + v.predatorBite + 1);
	assertEquals(v.radius, 37);
});

Deno.test('repair: any genome, however wild, satisfies every bound and invariant', () => {
	const random = lcg(11);
	for (let k = 0; k < 500; k++) {
		const wild = Object.fromEntries(NUMERIC.map(({ id, breed: [lo, hi] }) => [id, lo - (hi - lo) + 3 * (hi - lo) * random()]));
		const v = core.repair(unlocking(ALL, wild));
		assert(inBounds(v) && invariant(v), JSON.stringify(v));
	}
});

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
	assertEquals(Object.keys(b.pool[0].genome), core.defaults().unlocked);
});

Deno.test('breeder: every third run replays the least-run top genome; the others are repaired children', () => {
	const b = new core.Breeder(undefined, lcg(9));
	const base = { ...core.defaults(), radius: 41 };
	b.record({ ...base, animalBite: 77 }, run(50000));
	b.record({ ...base, animalBite: 77 }, run(50000));
	b.record({ ...base, animalBite: 88 }, run(40000));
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
	b.record({ ...core.defaults(), animalMaxAge: 5000, predatorRepro: 9999 }, run(80000));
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
	const v = { ...core.defaults(), animalBite: 123, radius: 41 };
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
	const v = unlocking(['radius', 'searchBudget', 'stroke'], { animalBite: 123 });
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
	b.record(unlocking(ALL, { radius: 200, animalBite: 77 }), run(90000));
	const v = unlocking(['animalBite'], { radius: 55 });
	const picks = [b.next(v), b.next(v), b.next(v)];
	assertEquals(picks.map((p) => p.radius), [55, 55, 55]);
	assertEquals(picks[2].animalBite, 77);
});

Deno.test('repair: a locked energy setting holds, and the unlocked ones give way to keep start + bite < repro < max energy', () => {
	const repro = core.repair(unlocking(['animalStartEnergy', 'animalBite', 'animalMaxEnergy'],
		{ animalStartEnergy: 140, animalBite: 190, animalRepro: 150, animalMaxEnergy: 170 }));
	assertEquals(repro.animalRepro, 150);
	assert(inBounds(repro) && invariant(repro), JSON.stringify(repro));
	const max = core.repair(unlocking(['animalStartEnergy', 'animalBite', 'animalRepro'],
		{ animalStartEnergy: 140, animalBite: 190, animalRepro: 400, animalMaxEnergy: 230 }));
	assertEquals(max.animalMaxEnergy, 230);
	assert(inBounds(max) && invariant(max), JSON.stringify(max));
	const locked = { animalStartEnergy: 140, animalBite: 190, animalRepro: 150, animalMaxEnergy: 170 };
	assertEquals(core.repair(unlocking([], locked)), unlocking([], locked));
});

Deno.test('storage: a breeding state saved before locks takes the default locks', () => {
	const breeder = { pool: [{ genome: core.genome(core.defaults()), runs: [run(7000)], score: 7000 }], runs: 1, best: 7000 };
	const old = { breed: true, breeder, live: null };
	assertEquals(core.loadBreeding(old), { ...old, unlocked: core.defaults().unlocked });
	assertEquals(core.loadBreeding({ ...old, unlocked: ['fade'] }).unlocked, ['fade']);
	assertEquals(core.loadBreeding(null), null);
});

// Settings an earlier page saved: shared mutation and mate hue, and seeds per mating.
const OLD = { radius: 41, hueMutation: 12, mateHue: 7, sizeMutation: 0.4, plantSeeds: 3 };
const SPLIT = {
	radius: 41, animalHueMutation: 12, predatorHueMutation: 12, plantHueTolerance: 7, animalHueTolerance: 7, predatorHueTolerance: 7,
	plantSizeTolerance: 0.4, animalSizeMutation: 0.4, predatorSizeMutation: 0.4,
};

Deno.test('upgrade: a shared setting saved by an earlier page goes to each species setting that replaced it; a removed one is dropped', () => {
	assertEquals(core.upgrade(OLD), SPLIT);
	assertEquals(core.upgrade({ ...OLD, unlocked: ['plantSeeds', 'hueMutation', 'radius'] }),
		{ ...SPLIT, unlocked: ['radius', 'animalHueMutation', 'predatorHueMutation'] });
	assertEquals(core.upgrade(core.defaults()), core.defaults());
});

Deno.test('storage: a saved breeding state upgrades its locks and genomes', () => {
	const breeder = { pool: [{ genome: { animalBite: 91, ...OLD }, runs: [run(7000)], score: 7000 }], runs: 1, best: 7000 };
	const loaded = core.loadBreeding({ breed: true, breeder, live: { genome: OLD, run: run(600) }, unlocked: ['mateHue'] });
	assertEquals(loaded.unlocked, ['plantHueTolerance', 'animalHueTolerance', 'predatorHueTolerance']);
	assertEquals(loaded.breeder.pool[0].genome, { animalBite: 91, ...SPLIT });
	assertEquals(loaded.live, { genome: SPLIT, run: run(600) });
});

Deno.test('genes: breeding may raise any max age to 10,000', () => {
	const caps = ['plantMaxAge', 'animalMaxAge', 'predatorMaxAge'].map((id) => core.GENES.find((g) => g.id === id).breed[1]);
	assertEquals(caps, [10000, 10000, 10000]);
});
