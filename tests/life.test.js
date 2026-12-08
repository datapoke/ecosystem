import { assert, assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { huntedBy, gpu, huntedWord, loadCore, readOrgs, readU32, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();
const { NONE, FREE, BIRTHS, DEATHS } = core;
const { female: FEMALE, male: MALE } = core.SEX;

// Test values differ from every default.
const SETTINGS = {
	plantCap: 40, animalCap: 30, predatorCap: 6, radius: 37, foodHueOffset: 110,
	animalCapacity: 16.25, animalBiteShare: 0.34, animalReproShare: 0.31, animalStartShare: 0.2,
	predatorCapacity: 37.5, predatorBiteShare: 0.2,
	// Moving is free unless a test prices it, so energy changes only by meals.
	animalThrust: 0.3, animalDrag: 0.5, animalFullMass: 3, animalWorkCost: 0, animalRestCost: 0, animalRoamShare: 1,
	predatorThrust: 0.4, predatorDrag: 0.5, predatorFullMass: 3, predatorWorkCost: 0, predatorRestCost: 0, predatorRoamShare: 1,
	animalHueTolerance: 6, animalDietHue: 9, animalSizeMutation: 0.7, animalDietSize: 0.3,
	minSize: 1, maxSize: 10,
};
const plant = (pos, extra = {}) => ({ pos, prev: pos, size: 4, max_size: 4, hue: 10, max_age: 1e6, ...extra });
// Size 4: max energy 16.25 × 16 = 260, bite 88.4. Hungry (deficit 160 ≥ bite 88.4), about to retarget (age 19 → 20), not moving, eats plants of hue 10.
const animal = (pos, extra = {}) => ({
	pos, prev: pos, size: 4, max_size: 4, hue: 120, energy: 100, max_age: 1e6, age: 19, vel: [0, 0], focus: NONE, ...extra,
});

// The test world has screen factor 1, so an animal's top speed is thrust ÷ drag.
const TOP = SETTINGS.animalThrust / SETTINGS.animalDrag;
// An animal's mass: lean mass size², plus (full − 1) × lean mass for each max energy it holds.
const massOf = ({ size, energy }) => size * size + (SETTINGS.animalFullMass - 1) * energy / SETTINGS.animalCapacity;
// Thrust and drag grow with lean mass, so a body's strength is its size².
const leanOf = ({ size }) => size * size;
// One frame of steering a body along a line, from speed `v` toward `want`, under the force limit and implicit drag.
const steer = (body, v, want) => {
	const [m, lean] = [massOf(body), leanOf(body)];
	const [thrust, drag] = [SETTINGS.animalThrust * lean, SETTINGS.animalDrag * lean];
	const f = Math.max(-thrust, Math.min(thrust, m * (want - v) + drag * want));
	return (v + f / m) / (1 + drag / m);
};

Deno.test('meal: 1,000 hungry animals on one plant produce one winner and one death', async () => {
	const animals = Array.from({ length: 1000 }, (_, k) => animal([100 + (k % 10) * 0.05, 100 + Math.floor(k / 100) * 0.05]));
	const sim = await simWith(core, device, { ...SETTINGS, animalCap: 1000 }, [[plant([100.2, 100.2])], animals, []]);
	await run(device, sim, ['grid', 'animals']);
	const counters = await readU32(device, sim.counters);
	assertEquals(counters[DEATHS + 0], 1);
	const orgs = await readOrgs(core, device, sim);
	const fed = orgs.slice(40, 1040).filter((o) => o.energy > 150);
	assertEquals(fed.length, 1);
	assertAlmostEquals(fed[0].energy, 100 + 88.4, 1e-3);
});

Deno.test('energy: max energy and the bite scale with size squared', async () => {
	// Size 2: max 16.25 × 4 = 65, bite 0.34 × 65 = 22.1; energy 30 leaves a deficit of 35, so it eats.
	const small = animal([100, 100], { size: 2, max_size: 2, energy: 30 });
	const sim = await simWith(core, device, SETTINGS, [[plant([100.3, 100], { size: 2, max_size: 2 })], [small], []]);
	await run(device, sim, ['grid', 'plants', 'animals', 'commit']);
	assertAlmostEquals((await readOrgs(core, device, sim))[40].energy, 30 + 22.1, 1e-3);
});

Deno.test('meal: a plant dying of age is never also eaten', async () => {
	const sim = await simWith(core, device, SETTINGS, [[plant([100, 100], { age: 9, max_age: 10 })], [animal([100.3, 100])], []]);
	await run(device, sim, ['grid', 'plants', 'animals']);
	const counters = await readU32(device, sim.counters);
	assertEquals(counters[DEATHS + 0], 1);
	const orgs = await readOrgs(core, device, sim);
	assertAlmostEquals(orgs[40].energy, 100, 1e-3);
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
	const sim = await simWith(core, device, { ...SETTINGS, animalFear }, [plants, [animal([100, 100], own)], [animal(at, { hue: 230, ...extra }), ...more]]);
	await run(device, sim, ['grid', 'animals']);
	return [await readOrgs(core, device, sim), await readU32(device, sim.counters)];
};

// Angle between headings a and b.
const apart = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
// Angle a off the heading straight away from a threat due east, which is ±π.
const offAway = (a) => apart(a, Math.PI);
// The heading of a vector.
const heading = ([x, y]) => Math.atan2(y, x);
const CALM = [0, 0];

Deno.test('fear: an animal flees a predator that could eat it before it chases food', async () => {
	const [orgs] = await fear(30, [120, 100], { plants: [plant([110, 100])] });
	assertEquals(orgs[40].focus, NONE);
	assert(offAway(heading(orgs[40].flee)) <= core.FLEE_JINK + 1e-4, `${orgs[40].flee}`);
	assertAlmostEquals(heading(orgs[40].vel), heading(orgs[40].flee), 1e-5);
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
	const sim = await simWith(core, device, { ...SETTINGS, predatorCap: predators.length, animalFear: 30 }, [[], animals, predators]);
	await run(device, sim, ['grid', 'animals']);
	return (await readOrgs(core, device, sim)).slice(40, 64);
};

Deno.test('fear: fleeing animals veer off the line away, each its own way', async () => {
	const off = (await herd((x, y) => [animal([x + 20, y], { hue: 230 })])).map((o) => offAway(heading(o.vel)));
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

Deno.test('fear: pushes that cancel, or a predator on the animal itself, leave it on its own heading, veered', async () => {
	for (const [at, more] of [[[110, 100], [animal([90, 100], { hue: 230 })]], [[100, 100], []]]) {
		const [orgs] = await fear(30, at, { own: { vel: [0, 0.3] }, more });
		assert(apart(heading(orgs[40].flee), Math.PI / 2) <= core.FLEE_JINK + 1e-4, `${at}: ${orgs[40].flee}`);
	}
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

// A fed female (deficit 10 < bite 88.4) about to retarget, beside a hungry male mid-interval.
const partnered = async (partnerAt, extra = {}, predators = []) => {
	const fed = animal([100, 100], { energy: 250 });
	const partner = animal(partnerAt, { age: 5, sex: MALE, ...extra });
	const sim = await simWith(core, device, SETTINGS, [[], [fed, partner], predators]);
	await run(device, sim, ['grid', 'animals']);
	return (await readOrgs(core, device, sim))[40];
};

Deno.test('partner: a fed female heads for a male her hue tolerance accepts', async () => {
	const near = await partnered([120, 100], { hue: 125 });
	assertEquals(near.focus, 41);
	assertAlmostEquals(heading(near.vel), 0, 1e-4);
	assertEquals((await partnered([120, 100], { hue: 127 })).focus, NONE);
	assertEquals((await partnered([120, 100], { sex: FEMALE })).focus, NONE);
});

// A fed animal (energy 250 of 260) at rest at [100, 100], after one frame.
const FED = { size: 4, energy: 250 };
const pace = async (animals, predators = [], own = {}, settings = {}) => {
	const fed = animal([100, 100], { ...FED, ...own });
	const sim = await simWith(core, device, { ...SETTINGS, animalFear: 30, ...settings }, [[], [fed, ...animals], predators]);
	await run(device, sim, ['grid', 'animals']);
	return (await readOrgs(core, device, sim))[40];
};

Deno.test('speed: a fleeing animal drives toward its top speed, however fed', async () => {
	const fled = await pace([], [animal([120, 100], { hue: 230 })]);
	assertAlmostEquals(Math.hypot(...fled.vel), steer(FED, 0, TOP), 1e-6);
	assert(offAway(heading(fled.vel)) <= core.FLEE_JINK + 1e-4, `${fled.vel}`);
});

Deno.test('fear: between retargets an animal holds its flee heading at top speed', async () => {
	// Mid-interval (age 5), fed, no predator anywhere: only the held direction moves it.
	const held = await pace([], [], { age: 5, flee: [Math.cos(2), Math.sin(2)] });
	assertAlmostEquals(heading(held.vel), 2, 1e-4);
	assertAlmostEquals(Math.hypot(...held.vel), steer(FED, 0, TOP), 1e-6);
});

Deno.test('speed: a female heads for a male at her top speed until within keeping distance', async () => {
	// 30 px off, braking would allow √(2 × thrust ÷ m × 30) > top speed, so she drives for top speed.
	const far = await pace([animal([130, 100], { age: 5, sex: MALE })]);
	assertAlmostEquals(far.vel[0], steer(FED, 0, TOP), 1e-6);
	// Within keeping distance she takes his velocity, and he stands still.
	assertEquals((await pace([animal([100 + core.KEEP - 1, 100], { age: 5, sex: MALE })])).vel, [0, 0]);
});

Deno.test('speed: a well-fed roamer dawdles at a quarter of its max energy over its energy of top speed', async () => {
	// Size 1 at energy 15 of 16.25; drag 5 leaves the step unclamped, so one frame from rest reaches it.
	const roamer = await pace([], [], { size: 1, max_size: 1, energy: 15 }, { animalDrag: 5 });
	const top = SETTINGS.animalThrust / 5;
	assertAlmostEquals(Math.hypot(...roamer.vel), top * 0.25 * 16.25 / 15, 1e-6);
});

Deno.test('speed: a roaming predator moves at its roaming share of top speed', async () => {
	// Size 1 and hungry, so it does not dawdle; drag 5 leaves the step unclamped, so one frame from rest reaches it.
	const roamer = animal([100, 100], { size: 1, max_size: 1, hue: 230, energy: 2 });
	const sim = await simWith(core, device, { ...SETTINGS, predatorDrag: 5, predatorRoamShare: 0.4 }, [[], [], [roamer]]);
	await run(device, sim, ['grid', 'predators']);
	assertAlmostEquals(Math.hypot(...(await readOrgs(core, device, sim))[70].vel), 0.4 * SETTINGS.predatorThrust / 5, 1e-6);
});

Deno.test('energy: braking costs work too', async () => {
	// A fed female moving east at 0.3 beside a still male wants his velocity, zero, and brakes at full thrust.
	const him = animal([100 + core.KEEP - 1, 100], { age: 5, sex: MALE });
	const after = await pace([him], [], { vel: [0.3, 0] }, { animalWorkCost: 2 });
	const v = steer(FED, 0.3, 0);
	assertAlmostEquals(after.vel[0], v, 1e-6);
	// Work is the force times the mean speed over the frame.
	assertAlmostEquals(FED.energy - after.energy, 2 * SETTINGS.animalThrust * leanOf(FED) * (0.3 + v) / 2, 1e-5);
	// Light and strong, a size-1 female stops dead in one frame; the stop still costs its force × mean speed.
	const light = { size: 1, max_size: 1, energy: 15 };
	const lightHim = animal([100 + core.KEEP - 1, 100], { ...light, age: 5, sex: MALE });
	const stopped = await pace([lightHim], [], { ...light, vel: [0.3, 0] }, { animalWorkCost: 2, animalThrust: 2 });
	assertAlmostEquals(Math.hypot(...stopped.vel), 0, 1e-6);
	assertAlmostEquals(light.energy - stopped.energy, 2 * massOf(light) * 0.3 * 0.3 / 2, 1e-5);
});

Deno.test('partner: within keeping distance the animal takes its partner\'s velocity', async () => {
	const close = await partnered([100 + core.KEEP - 1, 100], { vel: [0.3 * Math.cos(1.2), 0.3 * Math.sin(1.2)] });
	assertAlmostEquals(heading(close.vel), 1.2, 1e-4);
});

Deno.test('partner: a predator is fled before a partner is followed', async () => {
	const scared = await partnered([120, 100], {}, [animal([90, 100], { hue: 230 })]);
	assertEquals(scared.focus, NONE);
	assertAlmostEquals(Math.hypot(...scared.flee), 1, 1e-5);
});

Deno.test('fear: a predator within reach is fled, never eaten', async () => {
	const [orgs, counters] = await fear(30, [100.5, 100]);
	assertEquals([orgs[70].alive, counters[DEATHS + 2]], [1, 0]);
	assertAlmostEquals(orgs[40].energy, 100, 1e-3);
});

Deno.test('rows: only animals carry a fear distance', () => {
	assertEquals(core.speciesRows({ ...core.defaults(), animalFear: 30 }).map((r) => r.fear), [0, 30, 0]);
});

// A fed predator (max 37.5 × 16 = 600; deficit 50 < bite 120) at [100, 100], about to retarget, beside a partner of the other sex;
// a male keeps within 41 px of its food.
const RANGE = { ...SETTINGS, radius: 90, animalFear: 7, predatorRange: 41 };
const stalked = async (sex, preyAt, own = {}, settings = {}) => {
	const fed = animal([100, 100], { hue: 230, energy: 550, sex, ...own });
	const partner = animal([110, 100], { hue: 230, age: 5, sex: sex === MALE ? FEMALE : MALE });
	const sim = await simWith(core, device, { ...RANGE, ...settings }, [[], [animal(preyAt, { age: 5 })], [fed, partner]]);
	await run(device, sim, ['grid', 'predators']);
	return (await readOrgs(core, device, sim))[70];
};

Deno.test('sex: a fed male heads for food beyond its range, past a partner', async () => {
	const far = await stalked(MALE, [100, 160]);
	assertEquals(far.focus, 40);
	assertAlmostEquals(heading(far.vel), Math.PI / 2, 1e-4);
});

Deno.test('sex: a fed male roams while its food is within range', async () => {
	// Moving east, he wanders off it by at most WANDER; with thrust 20, steering for his food
	// would turn him south in one frame.
	const near = await stalked(MALE, [100, 130], { vel: [0.3, 0] }, { predatorThrust: 20 });
	assertEquals(near.focus, 40);
	assert(Math.abs(heading(near.vel)) <= core.WANDER + 1e-4, `${near.vel}`);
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

// An animal at the start of a retarget interval holding a flee due east, with no predator to renew it.
const held = (pos, extra = {}) => animal(pos, { age: 0, flee: [1, 0], ...extra });

Deno.test('momentum: a heavier consumer of the same size gains speed more slowly', async () => {
	// Both hold a flee due east from rest; masses 18.5 and 45.5.
	const sim = await simWith(core, device, SETTINGS, [[], [held([100, 100], { energy: 20 }), held([250, 100], { energy: 240 })], []]);
	await run(device, sim, ['grid', 'animals'], 3);
	const [light, heavy] = (await readOrgs(core, device, sim)).slice(40, 42).map((o) => Math.hypot(...o.vel));
	assert(light > 1.5 * heavy, `${light} ${heavy}`);
});

Deno.test('momentum: top speed under steady thrust is thrust ÷ drag, whatever the mass', async () => {
	// Light and heavy for their strength (mass 1.05 and 2.97 lean masses); drag 5 settles both within 19 frames of a held flee.
	const half = { size: 0.5, max_size: 0.5 };
	const strong = { ...SETTINGS, animalThrust: 3, animalDrag: 5 };
	const sim = await simWith(core, device, strong, [[], [held([50, 100], { ...half, energy: 0.1 }), held([250, 100], { ...half, energy: 4 })], []]);
	await run(device, sim, ['grid', 'animals'], 19);
	for (const o of (await readOrgs(core, device, sim)).slice(40, 42)) assertAlmostEquals(Math.hypot(...o.vel), 3 / 5, 1e-3);
});

Deno.test('momentum: a hunter runs onto a plant and eats it without slowing to a stop, from any heading, light or heavy', async () => {
	// The plant 20 px off, inside the 37 px sensing radius even after a heavy animal turns from 0.4 moving away.
	for (const energy of [30, 150]) {
		// Its hunting speed: top speed, slowed past a quarter of max energy 260.
		const hunt = TOP * Math.min(1, 65 / energy);
		for (const vel of [[0.4, 0], [-0.4, 0], [0, 0.4]]) {
			const sim = await simWith(core, device, SETTINGS, [[plant([120, 100])], [animal([100, 100], { energy, vel })], []]);
			let speed = Infinity;
			for (let frame = 0; frame < 300 && speed === Infinity; frame++) {
				await run(device, sim, ['grid', 'plants', 'animals', 'commit']);
				const orgs = await readOrgs(core, device, sim);
				if (!orgs[0].alive) speed = Math.hypot(...orgs[40].vel);
			}
			assert(speed >= hunt / 2 && speed < Infinity, `energy ${energy}, velocity ${vel}: ate at ${speed}, hunting ${hunt}`);
		}
	}
});

Deno.test('momentum: a light, strong hunter never steps past its plant', async () => {
	// Size 0.1 at energy 0.04 weighs 0.015 and, under a quarter full, hunts at top speed: 0.5 ÷ 0.05 = 10 px.
	const tiny = { size: 0.1, max_size: 0.1 };
	for (const start of [5, 10, 20, 30]) {
		const sim = await simWith(core, device, { ...SETTINGS, animalThrust: 0.5, animalDrag: 0.05 }, [
			[plant([100 + start, 100], tiny)], [animal([100, 100], { ...tiny, energy: 0.04 })], [],
		]);
		await run(device, sim, ['grid', 'plants', 'animals', 'commit'], 300);
		assertEquals((await readOrgs(core, device, sim))[0].alive, 0, `start ${start} px`);
	}
});

Deno.test('momentum: a hunter beside prey faster than its reach still eats it', async () => {
	// The prey holds a flee north at 1.2 px a frame; the predator, light and strong enough to match it
	// in one step, starts 4 px west, moving with it.
	const small = { size: 1, max_size: 1 };
	const prey = held([100, 60], { ...small, flee: [0, 1], vel: [0, 1.2], energy: 10 });
	const sim = await simWith(core, device, { ...SETTINGS, animalThrust: 0.6, predatorThrust: 3, predatorChase: 0 }, [
		[], [prey], [animal([96, 60], { ...small, hue: 230, energy: 2, vel: [0, 1.2] })],
	]);
	await run(device, sim, ['grid', 'animals', 'predators', 'commit'], 18);
	assertEquals((await readOrgs(core, device, sim))[40].alive, 0);
});

Deno.test('momentum: a hunter starting on its plant eats it and stays finite', async () => {
	const sim = await simWith(core, device, SETTINGS, [[plant([100, 100])], [animal([100, 100])], []]);
	await run(device, sim, ['grid', 'plants', 'animals', 'commit']);
	const orgs = await readOrgs(core, device, sim);
	assertEquals(orgs[0].alive, 0);
	assert([...orgs[40].pos, ...orgs[40].vel].every(Number.isFinite), JSON.stringify(orgs[40]));
});

Deno.test('momentum: a predator catches an animal fleeing in a straight line', async () => {
	// Top speeds 0.8 against 0.6, but at energy 15 of 37.5 the predator cruises at 0.5:
	// it closes only by matching the prey's velocity. It never gives up a chase.
	const small = { size: 1, max_size: 1 };
	const sim = await simWith(core, device, { ...SETTINGS, animalFear: 30, predatorChase: 0 }, [
		[], [animal([100, 100], { ...small, energy: 10 })], [animal([75, 100], { ...small, hue: 230, energy: 15 })],
	]);
	await run(device, sim, ['grid', 'animals', 'predators', 'commit'], 600);
	assertEquals((await readOrgs(core, device, sim))[40].alive, 0);
});

Deno.test('energy: a consumer with no thrust spends rest cost × mass; one accelerating spends more', async () => {
	const costs = { animalWorkCost: 2, animalRestCost: 0.01 };
	const spent = async (thrust) => {
		const sim = await simWith(core, device, { ...SETTINGS, ...costs, animalThrust: thrust }, [[], [held([100, 100])], []]);
		await run(device, sim, ['grid', 'animals']);
		return 100 - (await readOrgs(core, device, sim))[40].energy;
	};
	const body = { size: 4, energy: 100 };
	assertAlmostEquals(await spent(0), 0.01 * massOf(body), 1e-5);
	assertAlmostEquals(await spent(0.3), 0.01 * massOf(body) + 2 * 0.3 * leanOf(body) * steer(body, 0, TOP) / 2, 1e-5);
});

Deno.test('momentum: no behaviour applies more steering force than thrust', async () => {
	// Hunting, a partner chase then keeping near, roaming and fleeing, all spiral, half and all wander, frame by frame.
	for (const spiral of [100, 50, 0]) {
		const sim = await simWith(core, device, { ...SETTINGS, spiral, animalFear: 30 }, [
			[plant([60, 60])],
			[
				animal([20, 60]), animal([200, 60], { energy: 250 }), animal([215, 60], { sex: MALE, age: 5 }),
				animal([100, 150], { vel: [0.5, 0.1] }), animal([300, 150]),
			],
			[animal([320, 150], { hue: 230 })],
		]);
		let before = (await readOrgs(core, device, sim)).slice(40, 45);
		for (let frame = 0; frame < 40; frame++) {
			await run(device, sim, ['grid', 'plants', 'animals', 'commit']);
			const after = (await readOrgs(core, device, sim)).slice(40, 45);
			for (const [k, a] of after.entries()) {
				const b = before[k];
				if (!a.alive || !b.alive || a.gen !== b.gen) continue;
				const [m, lean] = [massOf(b), leanOf(b)];
				const force = [0, 1].map((i) => m * (a.vel[i] - b.vel[i]) + SETTINGS.animalDrag * lean * a.vel[i]);
				assert(Math.hypot(...force) <= SETTINGS.animalThrust * lean + 1e-4, `spiral ${spiral}%, animal ${k}, frame ${frame}: ${Math.hypot(...force)}`);
			}
			before = after;
		}
	}
});

Deno.test('momentum: a consumer at the minimum size stays finite and under top speed', async () => {
	// Size 0.1 weighs about 0.02, so drag ÷ mass is over 20.
	const tiny = held([100, 100], { size: 0.1, max_size: 0.1, energy: 0.1 });
	const sim = await simWith(core, device, SETTINGS, [[], [tiny], []]);
	for (let frame = 0; frame < 19; frame++) {
		await run(device, sim, ['grid', 'animals']);
		const o = (await readOrgs(core, device, sim))[40];
		assert(o.vel.every(Number.isFinite) && Math.hypot(...o.vel) <= TOP + 1e-4, `frame ${frame}: ${o.vel}`);
	}
});

Deno.test('defaults: a hungry predator runs down an animal fleeing from 20 px within its chase limit', async () => {
	const d = core.defaults();
	const small = { size: 1, max_size: 1 };
	const sim = await simWith(core, device, { plantCap: 4, animalCap: 4, predatorCap: 4 }, [
		[], [animal([100, 100], { ...small, energy: 100 })], [animal([80, 100], { ...small, hue: 120 + d.foodHueOffset, energy: 300 })],
	]);
	await run(device, sim, core.PASSES, d.predatorChase);
	assertEquals((await readOrgs(core, device, sim))[sim.rows[1].base].alive, 0);
});

// A hungry predator 30 px from an animal; neither moves, so the chase never ends in a meal.
// Roaming at a tenth of top speed, the predator keeps its prey in range wherever it roams.
const chased = async (frames) => {
	const sim = await simWith(core, device, { ...SETTINGS, predatorChase: 5, predatorRoamShare: 0.1 }, [[], [animal([100, 130], { age: 5 })], [animal([100, 100], { hue: 230 })]]);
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

// Offset 110: plant 10, animal 120, predator 230.
const chain = () => [[plant([50, 50])], [animal([150, 50], { age: 5 })], [animal([250, 50], { hue: 230, age: 5 })]];
const hues = async (sim) => (await readOrgs(core, device, sim)).filter((_, i) => [0, 40, 70].includes(i)).map((o) => o.hue);

Deno.test('hue: changing the food hue offset moves plants down and predators up by the change, animals staying, mid-run', async () => {
	const sim = await simWith(core, device, SETTINGS, chain());
	await run(device, sim, ['grid'], 3);
	sim.values = { ...sim.values, foodHueOffset: 170 };
	await run(device, sim, ['grid']);
	assertEquals([...await hues(sim), sim.frame], [310, 120, 290, 4]);
	sim.values = { ...sim.values, foodHueOffset: 110 };
	await run(device, sim, ['grid']);
	assertEquals(await hues(sim), [10, 120, 230]);
});

Deno.test('hue: a restart seeds hues for its own offset and shifts them no further', async () => {
	const sim = await simWith(core, device, SETTINGS, chain());
	await run(device, sim, ['grid']);
	sim.restart({ ...sim.values, foodHueOffset: 170 }, sim.world, chain());
	await run(device, sim, ['grid']);
	assertEquals(await hues(sim), [10, 120, 230]);
});

Deno.test('hue: a run saved before its hues caught up with a new offset catches up when resumed', async () => {
	const sim = await simWith(core, device, SETTINGS, chain());
	await run(device, sim, ['grid']);
	sim.values = { ...sim.values, foodHueOffset: 170 };
	const copy = new core.Sim(device);
	await copy.check();
	copy.resume(sim.values, sim.world, await sim.snapshot());
	await run(device, copy, ['grid']);
	assertEquals(await hues(copy), [310, 120, 290]);
});

// Two plants east of two animals; the near plant is nearer to both. The first animal retargets a frame before the second.
// The search weighs the near plant 1 and the far one 0.7; `crowd` adds inedible plants of weight 1 each.
const claimed = async (first, second, frames = 2, { crowd = 0, claimCrowd = 9 } = {}) => {
	const plants = [plant([110, 100]), plant([130, 100]), ...Array.from({ length: crowd }, () => plant([105, 95], { hue: 300 }))];
	const animals = [animal([100, 100], { age: 19, ...first }), animal([100, 104], { age: 18, ...second })];
	const sim = await simWith(core, device, { ...SETTINGS, claimCrowd }, [plants, animals, []]);
	await run(device, sim, ['grid', 'animals', 'commit'], frames);
	return (await readOrgs(core, device, sim)).slice(40, 42).map((o) => o.focus);
};
// Energy 250 of 260 leaves a deficit under the bite: fed. A fed male still seeks food.
const FED_MALE = { energy: 250, sex: MALE };

Deno.test('claim: a hunter\'s prey is passed over by other hunters', async () => {
	assertEquals(await claimed({}, {}), [0, 1]);
});

Deno.test('claim: a hunter claims only among fewer candidates than the claim setting', async () => {
	assertEquals(await claimed({}, {}, 2, { crowd: 7 }), [0, 1]);
	assertEquals(await claimed({}, {}, 2, { crowd: 8 }), [0, 0]);
	assertEquals(await claimed({}, {}, 2, { claimCrowd: 0 }), [0, 0]);
});

Deno.test('claim: in a crowd hungry predators claim nothing and may chase one animal together', async () => {
	// 9 inedible animals crowd the predators' home cell; the near animal is nearer to both.
	const prey = [animal([110, 100], { age: 5 }), animal([130, 100], { age: 5 })];
	const crowd = Array.from({ length: 9 }, () => animal([105, 95], { hue: 300, age: 5 }));
	const hunters = [animal([100, 100], { hue: 230 }), animal([100, 104], { hue: 230, age: 18 })];
	const sim = await simWith(core, device, { ...SETTINGS, claimCrowd: 9 }, [[], [...prey, ...crowd], hunters]);
	await run(device, sim, ['grid', 'predators', 'commit'], 2);
	assertEquals((await readOrgs(core, device, sim)).slice(70, 72).map((o) => o.focus), [40, 40]);
	assertEquals((await readU32(device, sim.locks))[huntedWord(core, 40)], 0);
});

Deno.test('claim: predators claim their prey too', async () => {
	// The near animal is nearer to both predators; the first retargets a frame before the second.
	const prey = [animal([110, 100], { age: 5 }), animal([130, 100], { age: 5 })];
	const hunters = [animal([100, 100], { hue: 230 }), animal([100, 104], { hue: 230, age: 18 })];
	const sim = await simWith(core, device, SETTINGS, [[], prey, hunters]);
	await run(device, sim, ['grid', 'predators', 'commit'], 2);
	assertEquals((await readOrgs(core, device, sim)).slice(70, 72).map((o) => o.focus), [40, 41]);
});

Deno.test('claim: a fed hunter keeping near food neither claims it nor is turned away from a claimed one', async () => {
	assertEquals(await claimed(FED_MALE, {}), [0, 0]);
	assertEquals(await claimed({}, FED_MALE), [0, 0]);
});

Deno.test('claim: a claim lapses when its hunter dies', async () => {
	// The first animal claims the near plant at frame 1 and dies of age at frame 2; the second retargets at frame 3.
	assertEquals((await claimed({ max_age: 21 }, { age: 17 }, 3))[1], 0);
});

Deno.test('claim: of two hungry hunters claiming one prey in one frame, one wins and the other waits', async () => {
	const sim = await simWith(core, device, SETTINGS, [[plant([110, 100])], [animal([100, 100]), animal([100, 100])], []]);
	await run(device, sim, ['grid', 'animals']);
	assertEquals((await readOrgs(core, device, sim)).slice(40, 42).map((o) => o.focus).sort(), [0, NONE]);
});

Deno.test('claim: each commit clears a claim whose hunter is after other prey, and keeps the targets', async () => {
	// Plants 0–2, claimed by animals 40–42; a claim word holds its hunter's slot + 1.
	const plants = [0, 1, 2].map((k) => plant([50 + 40 * k, 50]));
	const hunters = [animal([50, 60], { focus: 0 }), animal([90, 60], { focus: 1 }), animal([130, 60], { focus: 0 })];
	const sim = await simWith(core, device, SETTINGS, [plants, hunters, []]);
	for (const j of [0, 1, 2]) huntedBy(core, device, sim, j, 40 + j);
	await run(device, sim, ['commit']);
	const locks = await readU32(device, sim.locks);
	assertEquals([0, 1, 2].map((j) => locks[huntedWord(core, j)]), [41, 42, 0]);
});

Deno.test('chase: a meal starts the chase count afresh', async () => {
	const prey = animal([100.5, 100]);
	const sim = await simWith(core, device, { ...SETTINGS, predatorChase: 5 }, [[], [prey], [animal([100, 100], { hue: 230, chase: 3 })]]);
	await run(device, sim, ['grid', 'predators']);
	const hunter = (await readOrgs(core, device, sim))[70];
	assertEquals([hunter.chase, (await readU32(device, sim.counters))[DEATHS + 1]], [0, 1]);
});

Deno.test('rows: only predators give up a chase, and each consumer carries its own thrust and drag', () => {
	const rows = core.speciesRows({ ...core.defaults(), predatorChase: 77, animalThrust: 0.06, predatorDrag: 0.23 });
	assertEquals(rows.map((r) => r.chase), [0, 0, 77]);
	assertEquals([rows[1].thrust, rows[2].drag], [0.06, 0.23]);
});

Deno.test('roam: without prey, twin consumers spiral alike but wander apart, a little each frame', async () => {
	const headings = async (spiral) => {
		const twins = [animal([50, 50], { vel: [0.3, 0] }), animal([250, 150], { vel: [0.3, 0] })];
		const sim = await simWith(core, device, { ...SETTINGS, spiral }, [[], twins, []]);
		await run(device, sim, ['grid', 'animals']);
		return (await readOrgs(core, device, sim)).slice(40, 42).map((o) => heading(o.vel));
	};
	const [a, b] = await headings(100);
	assert(a !== 0 && a === b, `${a} ${b}`);
	const [c, d] = await headings(0);
	assert(c !== d && Math.abs(c) <= core.WANDER && Math.abs(d) <= core.WANDER, `${c} ${d}`);
});

Deno.test('roam: each roamer picks wandering or spiraling by the slider\'s odds, and keeps it while it roams', async () => {
	const roamers = Array.from({ length: 30 }, (_, k) => animal([12 * k + 6, 20 + 6 * k], { vel: [0.3, 0] }));
	const sim = await simWith(core, device, { ...SETTINGS, spiral: 50 }, [[], roamers, []]);
	await run(device, sim, ['grid', 'animals']);
	const picks = (await readOrgs(core, device, sim)).slice(40, 70).map((o) => o.roam);
	const { wander, spiral } = core.ROAMS;
	assert(picks.includes(wander) && picks.includes(spiral) && picks.every((p) => p === wander || p === spiral), `${picks}`);
	await run(device, sim, ['grid', 'animals'], 20);
	assertEquals((await readOrgs(core, device, sim)).slice(40, 70).map((o) => o.roam), picks);
});

Deno.test('roam: a roamer forgets its pick on finding food, and picks again when it next roams', async () => {
	// Seeded spiraling, at a slider that only ever picks wandering.
	const sim = await simWith(core, device, { ...SETTINGS, spiral: 0 }, [
		[plant([70, 60])], [animal([60, 60], { roam: core.ROAMS.spiral })], [],
	]);
	await run(device, sim, ['grid', 'plants', 'animals', 'commit']);
	const hunter = (await readOrgs(core, device, sim))[40];
	assertEquals([hunter.focus, hunter.roam], [0, core.ROAMS.none]);
	await run(device, sim, ['grid', 'plants', 'animals', 'commit'], 40);
	const [eaten, roamer] = await readOrgs(core, device, sim).then((orgs) => [orgs[0], orgs[40]]);
	assertEquals([eaten.alive, roamer.focus, roamer.roam], [0, NONE, core.ROAMS.wander]);
});

Deno.test('wrap: steering and movement take the short way across the edges', async () => {
	const world = [370, 222];
	// At rest, with food 4 px away across the west edge and 366 px away the long way east.
	const sim = await simWith(core, device, SETTINGS, [
		[plant([world[0] - 2, 100])],
		[animal([2, 100], { energy: 10 })],
		[],
	], world);
	await run(device, sim, ['grid', 'animals']);
	assertAlmostEquals(Math.abs(heading((await readOrgs(core, device, sim))[40].vel)), Math.PI, 1e-4);
	await run(device, sim, ['grid', 'plants', 'animals', 'commit'], 100);
	assertEquals((await readOrgs(core, device, sim))[0].alive, 0);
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
		const paid = Math.abs(orgs[i].energy - (170 + 88.4 - 0.31 * 260)) < 1e-3;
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

// Partner searches claim nothing, so they show what a search examines. A fed female seeks a male.
const SEEKER = { energy: 250 };
const UNSUITED = { sex: MALE, hue: 300, age: 5 };

Deno.test('budget: each candidate in reach is equally likely to be examined, whichever cell holds it', async () => {
	// 100 fed females share a spot; their home cell holds 200 males of another hue,
	// and one suitable male waits one cell east, 30 px away. With the females, 301 candidates.
	const finders = async (searchBudget) => {
		const crowd = Array.from({ length: 200 }, (_, k) => animal([100 + (k % 20) * 0.5, 100 + Math.floor(k / 20) * 0.5], UNSUITED));
		const seekers = Array.from({ length: 100 }, () => animal([105, 100], SEEKER));
		const male = animal([135, 100], { sex: MALE, age: 5 });
		const sim = await simWith(core, device, { ...SETTINGS, animalCap: 301, searchBudget }, [[], [...seekers, ...crowd, male], []]);
		await run(device, sim, ['grid', 'animals']);
		return (await readOrgs(core, device, sim)).slice(40, 140).filter((o) => o.focus === 340).length;
	};
	// A budget of 41 examines 41 of 301 candidates: about one female in seven finds him.
	const some = await finders(41);
	assert(some >= 5 && some <= 28, `${some} of 100`);
	assert(await finders(1) <= 3);
	assertEquals(await finders(320), 100);
});

Deno.test('budget: a crowd out of reach does not change what searchers either side of a cell edge see', async () => {
	// Cells are 37 px wide; the edge at x = 111 parts two groups of 20 fed females by 1 px.
	// 300 unsuited males crowd the cell at 37–74, inside only the west group's 3×3 block, where they
	// weigh almost nothing; a budget of 50 then examines every candidate, and reads all 341 in the block.
	const crowd = Array.from({ length: 300 }, (_, k) => animal([40 + (k % 20) * 0.5, 90 + Math.floor(k / 20) * 0.5], UNSUITED));
	const west = Array.from({ length: 20 }, () => animal([110.5, 100], SEEKER));
	const east = Array.from({ length: 20 }, () => animal([111.5, 100], SEEKER));
	const male = animal([111, 125], { sex: MALE, age: 5 });
	const sim = await simWith(core, device, { ...SETTINGS, animalCap: 341, searchBudget: 50 }, [[], [...west, ...east, ...crowd, male], []]);
	await run(device, sim, ['grid', 'animals']);
	const orgs = await readOrgs(core, device, sim);
	const found = (from) => orgs.slice(from, from + 20).filter((o) => o.focus === 380).length;
	assertEquals([found(40), found(60)], [20, 20]);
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

Deno.test('seed: each consumer starts with its start share of its own max energy', () => {
	const v = { ...core.defaults(), animalCap: 300, predatorCap: 100, animalStartShare: 0.21, predatorStartShare: 0.13, animalSizeMutation: 0.5, predatorSizeMutation: 0.5 };
	const rows = core.speciesRows(v);
	const [, animals, predators] = core.seedPopulation(v, [300, 200]);
	for (const [s, list] of [[1, animals], [2, predators]]) {
		assert(new Set(list.map((o) => o.size)).size > 1);
		for (const o of list) assertAlmostEquals(o.energy, rows[s].start_share * rows[s].capacity * o.size * o.size, 1e-9);
	}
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
	const sim = await simWith(core, device, SETTINGS, [[plant([10, 10])], [animal([50, 0], { vel: [1, 0], energy: 10 })], []], [300, 0]);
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
		const animals = [
			animal([100, 100], { energy: 170, age: 39, max_age: 300, vel: [0, 0.3] }),
			animal([103, 100], { energy: 170, age: 39, max_age: 300, hue: 125, sex, vel: [0, -0.3] }),
		];
		const plants = [plant([100.4, 100]), plant([103.4, 100])];
		// Max size 3 clamps the size-4 parents' young to size 3.
		const sim = await simWith(core, device, { ...SETTINGS, animalSizeMutation: 0, animalHueMutation: 0, maxSize: 3, ...overrides }, [plants, animals, []]);
		await run(device, sim, ['grid', 'animals', 'commit']);
		const orgs = (await readOrgs(core, device, sim)).slice(40, 70);
		parents = orgs.slice(0, 2);
		return orgs.filter((o) => o.alive && o.age === 0);
	};
	let parents;
	const young = await pair({ animalHueTolerance: 6 });
	assertEquals(young.length, 2);
	// Both young set off with the velocity of the parent that bore them, one of two distinct ones.
	assert(parents[0].vel.join() !== parents[1].vel.join(), JSON.stringify(parents.map((p) => p.vel)));
	assert(parents.some((p) => young.every((y) => y.vel.join() === p.vel.join())), JSON.stringify([young.map((y) => y.vel), parents.map((p) => p.vel)]));
	for (const y of young) {
		assert([120, 125].includes(y.hue) && y.size === 3, JSON.stringify(y));
		assertEquals(y.flee, CALM);
		assertAlmostEquals(y.energy, 0.2 * 16.25 * y.size * y.size, 1e-3);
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
