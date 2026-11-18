import { assert, assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readOrgs, readU32, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();
const { NONE, FREE, BIRTHS, DEATHS } = core;
const { female: FEMALE, male: MALE } = core.SEX;
// Turning radius 0: every consumer snaps to the heading it wants.
const SNAP = { animalTurnRadius: 0, predatorTurnRadius: 0 };

// Test values differ from every default.
const SETTINGS = {
	plantCap: 40, animalCap: 30, predatorCap: 6, radius: 37, foodHueOffset: 110,
	animalMoveEnergy: 0.2, animalBite: 90, animalMaxEnergy: 260, animalRepro: 80,
	animalHueTolerance: 6, animalDietHue: 9, animalSizeMutation: 0.7, animalDietSize: 0.3,
	minSize: 1, maxSize: 10,
};
const plant = (pos, extra = {}) => ({ pos, prev: pos, size: 4, max_size: 4, hue: 10, max_age: 1e6, ...extra });
// Hungry (deficit 160 ≥ bite 90), about to retarget (age 19 → 20), not moving, eats plants of hue 10.
const animal = (pos, extra = {}) => ({
	pos, prev: pos, size: 4, max_size: 4, hue: 120, energy: 100, max_age: 1e6, age: 19, speed: 0, dir: 0, focus: NONE, ...extra,
});

Deno.test('meal: 1,000 hungry animals on one plant produce one winner and one death', async () => {
	const animals = Array.from({ length: 1000 }, (_, k) => animal([100 + (k % 10) * 0.05, 100 + Math.floor(k / 100) * 0.05]));
	const sim = await simWith(core, device, { ...SETTINGS, animalCap: 1000 }, [[plant([100.2, 100.2])], animals, []]);
	await run(device, sim, ['grid', 'animals']);
	const counters = await readU32(device, sim.counters);
	assertEquals(counters[DEATHS + 0], 1);
	const orgs = await readOrgs(core, device, sim);
	const fed = orgs.slice(40, 1040).filter((o) => o.energy > 150);
	assertEquals(fed.length, 1);
	assertAlmostEquals(fed[0].energy, 100 - 0.2 + 90, 1e-3);
});

Deno.test('meal: a plant dying of age is never also eaten', async () => {
	const sim = await simWith(core, device, SETTINGS, [[plant([100, 100], { age: 9, max_age: 10 })], [animal([100.3, 100])], []]);
	await run(device, sim, ['grid', 'plants', 'animals']);
	const counters = await readU32(device, sim.counters);
	assertEquals(counters[DEATHS + 0], 1);
	const orgs = await readOrgs(core, device, sim);
	assertAlmostEquals(orgs[40].energy, 100 - 0.2, 1e-3);
});

Deno.test('focus: a focus slot reused by a newborn is dropped', async () => {
	// Slot 0 holds generation 3; the first animal remembers generation 2, the second generation 3.
	const prey = plant([300, 50], { gen: 3 });
	const stale = animal([200, 50], { age: 4, focus: 0, focus_gen: 2 });
	const fresh = animal([200, 150], { age: 4, focus: 0, focus_gen: 3 });
	const sim = await simWith(core, device, SETTINGS, [[prey], [stale, fresh], []]);
	await run(device, sim, ['grid', 'animals']);
	const orgs = await readOrgs(core, device, sim);
	assertEquals(orgs[40].focus, NONE);
	assertEquals(orgs[41].focus, 0);
});

// An animal at [100, 100] beside a predator at `at`, and any `more`; a predator of hue 230 eats animals of hue 120 at offset 110.
const fear = async (animalFear, at, { extra = {}, plants = [], own = {}, more = [] } = {}) => {
	const sim = await simWith(core, device, { ...SETTINGS, animalFear, ...SNAP }, [plants, [animal([100, 100], own)], [animal(at, { hue: 230, ...extra }), ...more]]);
	await run(device, sim, ['grid', 'animals']);
	return [await readOrgs(core, device, sim), await readU32(device, sim.counters)];
};

// Angle between headings a and b.
const apart = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
// Angle a off the heading straight away from a threat due east, which is ±π.
const offAway = (a) => apart(a, Math.PI);
// The heading of a flee direction; a calm animal's is zero.
const heading = ([x, y]) => Math.atan2(y, x);
const CALM = [0, 0];

Deno.test('fear: an animal flees a predator that could eat it before it chases food', async () => {
	const [orgs] = await fear(30, [120, 100], { plants: [plant([110, 100])] });
	assertEquals(orgs[40].focus, NONE);
	assert(offAway(heading(orgs[40].flee)) <= core.FLEE_JINK + 1e-4, `${orgs[40].flee}`);
	assertAlmostEquals(orgs[40].dir, heading(orgs[40].flee), 1e-5);
});

// 24 animals 60 px apart, each with the predators `around` places by it and no other within its fear distance.
const herd = async (around) => {
	const animals = [];
	const predators = [];
	for (let k = 0; k < 24; k++) {
		const [x, y] = [30 + (k % 6) * 60, 30 + Math.floor(k / 6) * 60];
		animals.push(animal([x, y]));
		predators.push(...around(x, y));
	}
	const sim = await simWith(core, device, { ...SETTINGS, predatorCap: predators.length, animalFear: 30, ...SNAP }, [[], animals, predators]);
	await run(device, sim, ['grid', 'animals']);
	return (await readOrgs(core, device, sim)).slice(40, 64);
};

Deno.test('fear: fleeing animals veer off the line away, each its own way', async () => {
	const off = (await herd((x, y) => [animal([x + 20, y], { hue: 230 })])).map((o) => offAway(o.dir));
	assert(off.every((a) => a <= core.FLEE_JINK + 1e-4), JSON.stringify(off));
	assert(Math.max(...off) - Math.min(...off) > core.FLEE_JINK / 2, JSON.stringify(off));
});

// Predators around an animal at [x, y]: one 10 px east, two 12 px to the south-west.
const flanked = (x, y) => [
	animal([x + 10, y], { hue: 230 }),
	...Array.from({ length: 2 }, () => animal([x - 12 * Math.SQRT1_2, y + 12 * Math.SQRT1_2], { hue: 230 })),
];

Deno.test('fear: an animal flees the combined push of every predator within its fear distance', async () => {
	// 24 copies, so a sum that drops farther predators read after the nearest fails.
	// Weights 2/3 east and 0.6 twice south-west: the push points 102° from fleeing the nearest.
	const want = Math.atan2(-1.2 * Math.SQRT1_2, -2 / 3 + 1.2 * Math.SQRT1_2);
	const off = (await herd(flanked)).map((o) => apart(heading(o.flee), want));
	assert(off.every((a) => a <= core.FLEE_JINK + 1e-4), JSON.stringify(off));
});

Deno.test('fear: pushes that cancel leave the animal on its own heading, veered', async () => {
	const [orgs] = await fear(30, [110, 100], { own: { dir: Math.PI / 2 }, more: [animal([90, 100], { hue: 230 })] });
	assert(apart(heading(orgs[40].flee), Math.PI / 2) <= core.FLEE_JINK + 1e-4, `${orgs[40].flee}`);
});

Deno.test('fear: a predator beyond the fear distance adds nothing to the push', async () => {
	// One 28 px east, one 36 px east: a push from the farther would turn the animal east.
	const [orgs] = await fear(30, [128, 100], { more: [animal([136, 100], { hue: 230 })] });
	assert(offAway(heading(orgs[40].flee)) <= core.FLEE_JINK + 1e-4, `${orgs[40].flee}`);
});

Deno.test('fear: a predator beyond the fear distance or the sensing radius, or one that cannot eat it, is ignored', async () => {
	assertEquals((await fear(30, [135, 100]))[0][40].flee, CALM);
	assertEquals((await fear(100, [140, 100]))[0][40].flee, CALM);
	assertEquals((await fear(30, [120, 100], { extra: { hue: 260 } }))[0][40].flee, CALM);
	assertEquals((await fear(0, [120, 100]))[0][40].flee, CALM);
});

// A fed female (deficit 10 < bite 90) about to retarget, beside a hungry male mid-interval.
const partnered = async (partnerAt, extra = {}, predators = []) => {
	const fed = animal([100, 100], { energy: 250 });
	const partner = animal(partnerAt, { age: 5, sex: MALE, ...extra });
	const sim = await simWith(core, device, { ...SETTINGS, ...SNAP }, [[], [fed, partner], predators]);
	await run(device, sim, ['grid', 'animals']);
	return (await readOrgs(core, device, sim))[40];
};

Deno.test('partner: a fed female heads for a male her hue tolerance accepts', async () => {
	const near = await partnered([120, 100], { hue: 125 });
	assertEquals(near.focus, 41);
	assertAlmostEquals(near.dir, 0, 1e-4);
	assertEquals((await partnered([120, 100], { hue: 127 })).focus, NONE);
	assertEquals((await partnered([120, 100], { sex: FEMALE })).focus, NONE);
});

// A fed animal (energy 250 of 260) at [100, 100] would idle at 0.25 × 260 / 250 of its speed 2.
const pace = async (animals, predators = [], own = {}) => {
	const fed = animal([100, 100], { energy: 250, speed: 2, ...own });
	const sim = await simWith(core, device, { ...SETTINGS, animalFear: 30, ...SNAP }, [[], [fed, ...animals], predators]);
	await run(device, sim, ['grid', 'animals']);
	return (await readOrgs(core, device, sim))[40].pos;
};

Deno.test('speed: an animal flees a predator at its top speed', async () => {
	const [x, y] = await pace([], [animal([120, 100], { hue: 230 })]);
	assertAlmostEquals(Math.hypot(x - 100, y - 100), 2, 1e-4);
});

Deno.test('fear: between retargets an animal holds its flee heading at top speed', async () => {
	// Mid-interval (age 5), fed, no predator anywhere: only the held direction moves it.
	const [x, y] = await pace([], [], { age: 5, flee: [Math.cos(2), Math.sin(2)] });
	assertAlmostEquals(heading([x - 100, y - 100]), 2, 1e-4);
	assertAlmostEquals(Math.hypot(x - 100, y - 100), 2, 1e-4);
});

Deno.test('speed: a female heads for a male at her top speed until within keeping distance', async () => {
	assertAlmostEquals((await pace([animal([130, 100], { age: 5, sex: MALE })]))[0], 102, 1e-4);
	assertAlmostEquals((await pace([animal([100 + core.KEEP - 1, 100], { age: 5, sex: MALE })]))[0], 100 + 2 * 0.25 * 260 / 250, 1e-4);
});

Deno.test('partner: within keeping distance the animal takes its partner\'s heading', async () => {
	const close = await partnered([100 + core.KEEP - 1, 100], { dir: 1.2 });
	assertAlmostEquals(close.dir, 1.2, 0.02);
});

Deno.test('partner: a predator is fled before a partner is followed', async () => {
	const scared = await partnered([120, 100], {}, [animal([90, 100], { hue: 230 })]);
	assertEquals(scared.focus, NONE);
	assertAlmostEquals(Math.hypot(...scared.flee), 1, 1e-5);
});

Deno.test('fear: a predator within reach is fled, never eaten', async () => {
	const [orgs, counters] = await fear(30, [100.5, 100]);
	assertEquals([orgs[70].alive, counters[DEATHS + 2]], [1, 0]);
	assertAlmostEquals(orgs[40].energy, 100 - 0.2, 1e-3);
});

Deno.test('rows: only animals carry a fear distance', () => {
	assertEquals(core.speciesRows({ ...core.defaults(), animalFear: 30 }).map((r) => r.fear), [0, 30, 0]);
});

// A fed predator (deficit 50 < bite 120) at [100, 100], about to retarget, beside a partner of the other sex;
// a male keeps within 41 px of its food.
const RANGE = { ...SETTINGS, radius: 90, animalFear: 7, predatorRange: 41, ...SNAP };
const stalked = async (sex, preyAt) => {
	const fed = animal([100, 100], { hue: 230, energy: 550, sex });
	const partner = animal([110, 100], { hue: 230, age: 5, sex: sex === MALE ? FEMALE : MALE });
	const sim = await simWith(core, device, RANGE, [[], [animal(preyAt, { age: 5 })], [fed, partner]]);
	await run(device, sim, ['grid', 'predators']);
	return (await readOrgs(core, device, sim))[70];
};

Deno.test('sex: a fed male heads for food beyond its range, past a partner', async () => {
	const far = await stalked(MALE, [100, 160]);
	assertEquals(far.focus, 40);
	assertAlmostEquals(far.dir, Math.PI / 2, 1e-4);
});

Deno.test('sex: a fed male roams while its food is within range', async () => {
	const near = await stalked(MALE, [100, 130]);
	assertEquals(near.focus, 40);
	assert(Math.abs(near.dir) < 0.1, `${near.dir}`);
});

Deno.test('sex: a fed female heads for a partner, past food', async () => {
	assertEquals((await stalked(FEMALE, [100, 160])).focus, 71);
});

Deno.test('rows: each consumer carries a food range, a margin beyond its prey\'s fear distance and inside the radius', () => {
	const range = (v) => core.speciesRows({ ...core.defaults(), animalFear: 7, radius: 90, ...v }).map((r) => r.range);
	assertEquals(range({ animalRange: 33, predatorRange: 41 }), [0, 33, 41]);
	assertEquals(range({ animalRange: 9, predatorRange: 9 }), [0, core.RANGE_MARGIN, 7 + core.RANGE_MARGIN]);
	assertEquals(range({ animalRange: 89, predatorRange: 89 }), [0, 90 - core.RANGE_MARGIN, 90 - core.RANGE_MARGIN]);
	// No range clears the fear distance at radius 30, so the radius bound wins; none fits at all at radius 10.
	assertEquals(range({ predatorRange: 41, radius: 30 })[2], 30 - core.RANGE_MARGIN);
	assertEquals(range({ predatorRange: 41, radius: 10 })[2], 0);
	const d = core.defaults();
	assertEquals(core.speciesRows(d).map((r) => r.range), [0, d.animalRange, d.predatorRange]);
});

Deno.test('sex: matings bear young of both sexes', async () => {
	// Twenty female–male pairs, far apart, each beside its own plant.
	const animals = [];
	const plants = [];
	for (let k = 0; k < 20; k++) {
		const [x, y] = [20 + (k % 5) * 70, 20 + Math.floor(k / 5) * 50];
		for (const sex of [FEMALE, MALE]) animals.push(animal([x + 3 * sex, y], { energy: 170, age: 39, max_age: 300, sex }));
		plants.push(plant([x + 0.4, y]), plant([x + 3.4, y]));
	}
	const sim = await simWith(core, device, { ...SETTINGS, animalCap: 120 }, [plants, animals, []]);
	await run(device, sim, ['grid', 'animals', 'commit']);
	const young = (await readOrgs(core, device, sim)).slice(40, 160).filter((o) => o.alive && o.age === 0);
	assert(young.length >= 10, `${young.length} young`);
	assert([FEMALE, MALE].every((sex) => young.some((o) => o.sex === sex)), JSON.stringify(young.map((o) => o.sex)));
});

Deno.test('radius: food 36 px away in any direction is found from anywhere in a cell', async () => {
	// Cells are 37 px wide here; the animal sits near the west edge, the middle and the east edge of one.
	for (const x of [76, 92.5, 109]) {
		for (const [dx, dy] of [[36, 0], [-36, 0], [0, 36], [0, -36]]) {
			const sim = await simWith(core, device, SETTINGS, [[plant([x + dx, 92.5 + dy])], [animal([x, 92.5])], []]);
			await run(device, sim, ['grid', 'animals']);
			assertEquals((await readOrgs(core, device, sim))[40].focus, 0, `animal at ${x}, food at ${dx}, ${dy}`);
		}
	}
});

Deno.test('radius: food just outside is invisible, food just inside is found', async () => {
	const out = animal([50, 50]);
	const inn = animal([250, 50]);
	const plants = [plant([50 + 38, 50]), plant([250 + 36, 50])];
	const sim = await simWith(core, device, SETTINGS, [plants, [out, inn], []]);
	await run(device, sim, ['grid', 'animals']);
	const orgs = await readOrgs(core, device, sim);
	assertEquals(orgs[40].focus, NONE);
	assertEquals(orgs[41].focus, 1);
});

Deno.test('diet: wrong hue or wrong size is not food', async () => {
	const plants = [plant([60, 60], { hue: 10 + 30 }), plant([260, 60], { max_size: 4.5 })];
	const sim = await simWith(core, device, SETTINGS, [plants, [animal([50, 60]), animal([250, 60])], []]);
	await run(device, sim, ['grid', 'animals']);
	const orgs = await readOrgs(core, device, sim);
	assertEquals(orgs[40].focus, NONE);
	assertEquals(orgs[41].focus, NONE);
});

Deno.test('turn: each species turns no tighter than its own turning radius', async () => {
	// Hungry and at full speed 1, each heads east with its food 30 px south: radius 20 turns 1/20 rad, radius 10 turns 1/10.
	const sim = await simWith(core, device, { ...SETTINGS, animalTurnRadius: 20, predatorTurnRadius: 10 }, [
		[plant([100, 130])],
		[animal([100, 100], { speed: 1, energy: 50 }), animal([250, 130], { age: 5 })],
		[animal([250, 100], { hue: 230, speed: 1 })],
	]);
	await run(device, sim, ['grid', 'animals', 'predators']);
	const orgs = await readOrgs(core, device, sim);
	assertAlmostEquals(orgs[40].dir, 1 / 20, 1e-5);
	assertAlmostEquals(orgs[70].dir, 1 / 10, 1e-5);
});

// A hungry predator 30 px from an animal; neither moves, so the chase never ends in a meal.
const chased = async (frames) => {
	const sim = await simWith(core, device, { ...SETTINGS, predatorChase: 5 }, [[], [animal([100, 130], { age: 5 })], [animal([100, 100], { hue: 230 })]]);
	const foci = [];
	for (const f of frames) {
		await run(device, sim, ['grid', 'predators'], f - sim.frame);
		foci.push((await readOrgs(core, device, sim))[70].focus);
	}
	return foci;
};

Deno.test('chase: a hungry predator gives up after its chase limit and roams one retarget interval before hunting again', async () => {
	// It retargets at frames 1, 21 and 41; it gives up at frame 5 and skips the search at 21.
	assertEquals(await chased([1, 4, 5, 21, 40, 41]), [40, 40, NONE, NONE, NONE, 40]);
});

Deno.test('chase: a meal starts the chase count afresh', async () => {
	const prey = animal([100.5, 100]);
	const sim = await simWith(core, device, { ...SETTINGS, predatorChase: 5 }, [[], [prey], [animal([100, 100], { hue: 230, chase: 3 })]]);
	await run(device, sim, ['grid', 'predators']);
	const hunter = (await readOrgs(core, device, sim))[70];
	assertEquals([hunter.chase, (await readU32(device, sim.counters))[DEATHS + 1]], [0, 1]);
});

Deno.test('rows: only predators give up a chase, and each consumer carries its own turning radius', () => {
	const rows = core.speciesRows({ ...core.defaults(), predatorChase: 77, animalTurnRadius: 6, predatorTurnRadius: 23 });
	assertEquals(rows.map((r) => [r.chase, r.turn_radius]), [[0, 0], [0, 6], [77, 23]]);
});

Deno.test('roam: without prey, twin consumers spiral alike but wander apart, a little each frame', async () => {
	const headings = async (roam) => {
		const twins = [animal([50, 50]), animal([250, 150])];
		const sim = await simWith(core, device, { ...SETTINGS, roam }, [[], twins, []]);
		await run(device, sim, ['grid', 'animals']);
		return (await readOrgs(core, device, sim)).slice(40, 42).map((o) => o.dir);
	};
	const [a, b] = await headings('spiral');
	assert(a !== 0 && a === b, `${a} ${b}`);
	const [c, d] = await headings('wander');
	assert(c !== d && Math.abs(c) <= core.WANDER && Math.abs(d) <= core.WANDER, `${c} ${d}`);
});

Deno.test('wrap: steering and movement take the short way across the edges', async () => {
	const world = [370, 222];
	const sim = await simWith(core, device, { ...SETTINGS, ...SNAP }, [
		[plant([world[0] - 2, 100])],
		[animal([2, 100], { speed: 1, energy: 10 })],
		[],
	], world);
	await run(device, sim, ['grid', 'animals']);
	const [a] = (await readOrgs(core, device, sim)).slice(40);
	assertAlmostEquals(Math.abs(a.dir), Math.PI, 1e-4);
	assertAlmostEquals(a.pos[0], 1, 1e-4);
	await run(device, sim, ['grid', 'animals'], 2);
	const [b] = (await readOrgs(core, device, sim)).slice(40);
	assertAlmostEquals(b.pos[0], world[0] - 1, 1e-3);
});

Deno.test('mate: each animal mates at most once a frame, under contention', async () => {
	// 24 animals of alternating sex, each beside its own plant, all able to mate; the plants sit within 1 px.
	const animals = [];
	const plants = [];
	for (let k = 0; k < 24; k++) {
		const x = 100 + (k % 6) * 3;
		const y = 100 + Math.floor(k / 6) * 3;
		animals.push(animal([x, y], { energy: 170, age: 39, max_age: 300, sex: k % 2 }));
		plants.push(plant([x + 0.4, y]));
	}
	const sim = await simWith(core, device, { ...SETTINGS, animalCap: 60 }, [plants, animals, []]);
	await run(device, sim, ['grid', 'animals']);
	const counters = await readU32(device, sim.counters);
	const locks = await readU32(device, sim.locks);
	const orgs = await readOrgs(core, device, sim);
	const initiators = [];
	const partners = [];
	for (let i = 40; i < 64; i++) {
		const paid = Math.abs(orgs[i].energy - (170 - 0.2 + 90 - 80)) < 1e-3;
		if (paid) initiators.push(i);
		if (locks[i * core.LOCK_WORDS + core.LOCK.owed] === 1) partners.push(i);
	}
	assert(initiators.length > 0, 'nobody mated');
	assertEquals(counters[BIRTHS + 1], 2 * initiators.length);
	assertEquals(partners.length, initiators.length);
	assertEquals(initiators.filter((i) => partners.includes(i)), []);
});

Deno.test('commit: births beyond the free slots are dropped and no slot is handed out twice', async () => {
	// Capacity 8: six mature plants, one dying far away, one free slot.
	// Three pairs far apart, so all pair up: 3 births for 2 open slots.
	const maters = [plant([100, 100]), plant([101, 100]), plant([200, 50]), plant([201, 50]), plant([300, 120]), plant([301, 120])];
	const dying = plant([300, 200], { age: 9, max_age: 10 });
	const sim = await simWith(core, device, { ...SETTINGS, plantCap: 8 }, [[...maters, dying], [], []]);
	await run(device, sim, ['grid', 'plants', 'commit']);
	const counters = await readU32(device, sim.counters);
	assertEquals(counters[BIRTHS + 0], 2, 'the birth count is what was placed');
	assertEquals(counters[DEATHS + 0], 1);
	const orgs = (await readOrgs(core, device, sim)).slice(0, 8);
	assertEquals(orgs.filter((o) => o.alive).length, 8);
	assertEquals(counters[FREE + 0], 0);
	assertEquals(orgs.filter((o) => o.alive && o.age === 0).length, 2);
	assertEquals(orgs[6].gen, 1);
});

Deno.test('commit: alive equals capacity minus free after a long run', async () => {
	const values = { ...core.defaults(), plantCap: 400, animalCap: 200, predatorCap: 60, radius: 30 };
	const world = [370, 222];
	const sim = await simWith(core, device, values, core.seedPopulation(values, world, Math.random), world);
	await run(device, sim, core.PASSES, 300);
	const counters = await readU32(device, sim.counters);
	const orgs = await readOrgs(core, device, sim);
	const free = await readU32(device, sim.free);
	for (const [s, { base, cap }] of sim.rows.entries()) {
		const alive = orgs.slice(base, base + cap).filter((o) => o.alive).length;
		assertEquals(alive, cap - counters[FREE + s], `species ${s}`);
		const slots = Array.from(free.slice(base, base + counters[FREE + s]));
		assertEquals(new Set(slots).size, slots.length, `species ${s}: duplicate free slot`);
		for (const slot of slots) assertEquals(orgs[slot].alive, 0, `free slot ${slot} is alive`);
	}
});

Deno.test('budget: each candidate in reach is equally likely to be examined, whichever cell holds it', async () => {
	// 100 animals share a spot; their home cell holds 200 inedible plants, and one edible plant waits one cell east, 30 px away.
	const finders = async (searchBudget) => {
		const plants = Array.from({ length: 200 }, (_, k) => plant([100 + (k % 20) * 0.5, 100 + Math.floor(k / 20) * 0.5], { hue: 300 }));
		plants.push(plant([135, 100]));
		const animals = Array.from({ length: 100 }, () => animal([105, 100]));
		const sim = await simWith(core, device, { ...SETTINGS, plantCap: 300, animalCap: 100, searchBudget }, [plants, animals, []]);
		await run(device, sim, ['grid', 'animals']);
		return (await readOrgs(core, device, sim)).slice(300, 400).filter((o) => o.focus === 200).length;
	};
	// A budget of 41 examines 41 of 201 candidates: about one animal in five finds it.
	const some = await finders(41);
	assert(some >= 8 && some <= 35, `${some} of 100`);
	assert(await finders(1) <= 3);
	assertEquals(await finders(260), 100);
});

Deno.test('budget: a crowd out of reach does not change what searchers either side of a cell edge see', async () => {
	// Cells are 37 px wide; the edge at x = 111 parts the two groups by 1 px.
	// 300 inedible plants crowd the cell at 37–74, inside only the west group's 3×3 block;
	// a budget of 50 lets a search read all 301, so the read cap does not bind.
	const crowd = Array.from({ length: 300 }, (_, k) => plant([40 + (k % 20) * 0.5, 90 + Math.floor(k / 20) * 0.5], { hue: 300 }));
	const food = plant([111, 125]);
	const west = Array.from({ length: 100 }, () => animal([110.5, 100]));
	const east = Array.from({ length: 100 }, () => animal([111.5, 100]));
	const sim = await simWith(core, device, { ...SETTINGS, plantCap: 301, animalCap: 200, searchBudget: 50 }, [[...crowd, food], [...west, ...east], []]);
	await run(device, sim, ['grid', 'animals']);
	const orgs = await readOrgs(core, device, sim);
	const found = (from) => orgs.slice(from, from + 100).filter((o) => o.focus === 300).length;
	assertEquals([found(301), found(401)], [100, 100]);
});

Deno.test('budget: searchers in one crowded cell sample different candidates', async () => {
	const plants = Array.from({ length: 100 }, (_, k) => plant([92 + (k % 10) * 0.3, 92 + Math.floor(k / 10) * 0.3]));
	const animals = Array.from({ length: 20 }, () => animal([105, 105]));
	const sim = await simWith(core, device, { ...SETTINGS, plantCap: 100, searchBudget: 4 }, [plants, animals, []]);
	await run(device, sim, ['grid', 'animals']);
	const foci = (await readOrgs(core, device, sim)).slice(100, 120).map((o) => o.focus);
	// A budget of 4 examines 4 of the 100 on average, so a searcher may examine none.
	const found = foci.filter((f) => f !== NONE);
	assert(found.length >= 15 && new Set(found).size > 5, JSON.stringify(foci));
});

Deno.test('seed: 20% of plant capacity, 10% of animal capacity and 5% of predator capacity', () => {
	const v = { ...core.defaults(), plantCap: 1000, animalCap: 700, predatorCap: 400 };
	assertEquals(core.seedPopulation(v, [300, 200]).map((list) => list.length), [200, 70, 20]);
});

Deno.test('seed: tiny capacities still start two of every species', () => {
	const v = { ...core.defaults(), plantCap: 4, animalCap: 2, predatorCap: 2 };
	assertEquals(core.seedPopulation(v, [300, 200]).map((list) => list.length), [2, 2, 2]);
});

Deno.test('seed: about half of each consumer species starts male', () => {
	const [plants, ...consumers] = core.seedPopulation({ ...core.defaults(), plantCap: 500, animalCap: 1700, predatorCap: 3300 }, [300, 200]);
	assertEquals(plants.every((p) => (p.sex ?? FEMALE) === FEMALE), true);
	for (const list of consumers) {
		const share = list.filter((o) => o.sex === MALE).length / list.length;
		assert(share > 0.35 && share < 0.65 && list.every((o) => [FEMALE, MALE].includes(o.sex)), `${share}`);
	}
});

Deno.test('seed: consumer ages are staggered across the retarget interval', () => {
	let state = 12345;
	const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
	const [, animals] = core.seedPopulation({ ...core.defaults(), animalCap: 1700 }, [300, 200], random);
	assertEquals(new Set(animals.map((a) => a.age % core.RETARGET)).size, core.RETARGET);
});

Deno.test('world: a zero-height window keeps positions finite', async () => {
	const sim = await simWith(core, device, SETTINGS, [[plant([10, 10])], [animal([50, 0], { speed: 1, energy: 10 })], []], [300, 0]);
	assertEquals(sim.world, [300, 1]);
	await run(device, sim, core.PASSES, 3);
	const [a] = (await readOrgs(core, device, sim)).slice(40);
	assertEquals(Number.isFinite(a.pos[0]) && Number.isFinite(a.pos[1]), true);
});

Deno.test('budget: a narrow grid reads each neighbour cell once', async () => {
	// World 200 x 600 at radius 90 is a 2 x 6 grid of 100 px cells; the walk wraps.
	const crowd = Array.from({ length: 20 }, (_, k) => plant([150 + (k % 5), 150 + Math.floor(k / 5)], { hue: 300 }));
	const food = plant([50, 590]);
	const sim = await simWith(core, device, { ...SETTINGS, radius: 90, searchBudget: 30 }, [[...crowd, food], [animal([50, 20])], []], [200, 600]);
	await run(device, sim, ['grid', 'animals']);
	assertEquals((await readOrgs(core, device, sim))[40].focus, 20);
});

Deno.test('turn: food inside the turning circle is reached, not orbited forever', async () => {
	// Speed 1 on a 2 px turning radius; the plant sits at that circle's centre.
	const sim = await simWith(core, device, { ...SETTINGS, animalTurnRadius: 2 }, [
		[plant([100, 102])],
		[animal([100, 100], { speed: 1, energy: 50 })],
		[],
	]);
	await run(device, sim, ['grid', 'plants', 'animals', 'commit'], 30);
	assertEquals((await readOrgs(core, device, sim))[0].alive, 0);
});

const sown = async (overrides, partner = {}) => {
	const sim = await simWith(core, device, { ...SETTINGS, ...overrides }, [[plant([100, 100]), plant([101, 100], partner)], [], []]);
	await run(device, sim, ['grid', 'plants', 'commit']);
	const births = (await readU32(device, sim.counters))[BIRTHS + 0];
	return [births, (await readOrgs(core, device, sim)).slice(0, 40).filter((o) => o.alive && o.age === 0)];
};

Deno.test('plants: a mating sows one seed, within the set spread, with the set mutations', async () => {
	const [births, seeds] = await sown({ plantSpread: 0.5, plantScatter: 0, plantHueMutation: 0, plantSizeMutation: 0 });
	assertEquals([births, seeds.length], [1, 1]);
	// Spread 0.5 × size 4 puts each seed within 2 px of its parent at x 100 or 101.
	for (const s of seeds) {
		assert(Math.abs(s.pos[0] - 100.5) <= 2.5 && Math.abs(s.pos[1] - 100) <= 2, JSON.stringify(s.pos));
		assertEquals([s.hue, s.max_size], [10, 4]);
	}
});

Deno.test('plants: scattered seeds land anywhere in the world', async () => {
	const [, seeds] = await sown({ plantSpread: 0.5, plantScatter: 1 });
	assertEquals(seeds.length, 1);
	assert(seeds.every((s) => Math.hypot(s.pos[0] - 100, s.pos[1] - 100) > 20), JSON.stringify(seeds.map((s) => s.pos)));
});

Deno.test('plants: they grow by the set share of their size and mate from the set share', async () => {
	// Half grown: at the default mating share of 0.75 neither would mate.
	const half = (pos) => plant(pos, { size: 2 });
	const sim = await simWith(core, device, { ...SETTINGS, plantGrowth: 5, plantMateSize: 0.5 }, [[half([100, 100]), half([101, 100])], [], []]);
	await run(device, sim, ['grid', 'plants']);
	assertEquals((await readU32(device, sim.counters))[BIRTHS + 0], 1);
	const sizes = (await readOrgs(core, device, sim)).slice(0, 2).map((o) => o.size).sort();
	assertAlmostEquals(sizes[0], 1.1, 1e-5);
	assertAlmostEquals(sizes[1], 2.2, 1e-5);
});

Deno.test('seed: plant lifespans spread over the set age jitter', () => {
	const v = { ...core.defaults(), plantCap: 500, plantMaxAge: 77, plantAgeJitter: 0 };
	assertEquals(new Set(core.seedPopulation(v, [300, 200])[0].map((p) => p.max_age)), new Set([77]));
	const spread = core.seedPopulation({ ...v, plantAgeJitter: 30 }, [300, 200])[0].map((p) => p.max_age);
	assert(spread.every((a) => a >= 77 && a <= 107) && Math.max(...spread) > 100, `${Math.min(...spread)}..${Math.max(...spread)}`);
});

Deno.test('plants: they mate within their own hue and size tolerances', async () => {
	// The partner is 5° and 0.3 off: inside tolerances of 6° and 0.4, outside 3° or 0.2.
	const off = { hue: 15, max_size: 4.3, size: 4.3 };
	assertEquals((await sown({ plantHueTolerance: 6, plantSizeTolerance: 0.4 }, off))[0], 1);
	assertEquals((await sown({ plantHueTolerance: 3, plantSizeTolerance: 0.4 }, off))[0], 0);
	assertEquals((await sown({ plantHueTolerance: 6, plantSizeTolerance: 0.2 }, off))[0], 0);
});

Deno.test('mate: animals mate with the other sex within their own hue tolerance and bear young by their own mutations', async () => {
	// Two well-fed animals 5° apart, each beside its own plant: a female and, by default, a male.
	const pair = async (overrides, sex = MALE) => {
		const animals = [animal([100, 100], { energy: 170, age: 39, max_age: 300 }), animal([103, 100], { energy: 170, age: 39, max_age: 300, hue: 125, sex })];
		const plants = [plant([100.4, 100]), plant([103.4, 100])];
		const sim = await simWith(core, device, { ...SETTINGS, animalSizeMutation: 0, animalHueMutation: 0, ...overrides }, [plants, animals, []]);
		await run(device, sim, ['grid', 'animals', 'commit']);
		return (await readOrgs(core, device, sim)).slice(40, 70).filter((o) => o.alive && o.age === 0);
	};
	const young = await pair({ animalHueTolerance: 6 });
	assertEquals(young.length, 2);
	for (const y of young) {
		assert([120, 125].includes(y.hue) && y.size === 4, JSON.stringify(y));
		assertEquals(y.flee, CALM);
	}
	assertEquals((await pair({ animalHueTolerance: 3 })).length, 0);
	assertEquals((await pair({ animalHueTolerance: 6 }, FEMALE)).length, 0);
});

Deno.test('rows: each species carries its own mutations and mating tolerances', () => {
	const rows = core.speciesRows({
		...core.defaults(), plantHueMutation: 2.5, plantHueTolerance: 5.5, plantSizeMutation: 0.05, plantSizeTolerance: 0.35,
		animalHueMutation: 9.5, animalHueTolerance: 6.5, animalSizeMutation: 0.15, predatorHueMutation: 3.5, predatorHueTolerance: 2.5, predatorSizeMutation: 0.25,
	});
	const pick = ({ hue_mut, mate_hue, size_mut, mate_size }) => [hue_mut, mate_hue, size_mut, mate_size];
	assertEquals(rows.map(pick), [[2.5, 5.5, 0.05, 0.35], [9.5, 6.5, 0.15, 0.15], [3.5, 2.5, 0.25, 0.25]]);
});
