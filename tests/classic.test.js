import { assert, assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readOrgs, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();
const { NONE } = core;
const { male: MALE } = core.SEX;

// The classic model, with test values that differ from every default.
const SETTINGS = {
	model: 'classic', plantCap: 40, animalCap: 30, predatorCap: 6, radius: 37, foodHueOffset: 110,
	animalMoveEnergy: 0.2, animalBite: 90, animalMaxEnergy: 260, animalRepro: 80, animalStartEnergy: 33,
	animalHueTolerance: 6, animalDietHue: 9, animalSizeMutation: 0.7, animalDietSize: 0.3, minSize: 1, maxSize: 10,
};
// Turning radius 0: every consumer snaps to the heading it wants.
const SNAP = { animalTurnRadius: 0, predatorTurnRadius: 0 };
const plant = (pos, extra = {}) => ({ pos, prev: pos, size: 4, max_size: 4, hue: 10, max_age: 1e6, ...extra });
// Hungry (deficit 160 ≥ bite 90), about to retarget (age 19 → 20), standing still, eats plants of hue 10.
const animal = (pos, extra = {}) => ({
	pos, prev: pos, size: 4, max_size: 4, hue: 120, energy: 100, max_age: 1e6, age: 19, vel: [0, 0], focus: NONE, ...extra,
});
// A classic consumer keeps its heading and base speed as one vector.
const moving = (speed, dir = 0) => [speed * Math.cos(dir), speed * Math.sin(dir)];
const heading = ([x, y]) => Math.atan2(y, x);

Deno.test('classic meal: a hungry animal eats the fixed bite, whatever its size, and pays the flat move energy', async () => {
	const small = { size: 2, max_size: 2 };
	const sim = await simWith(core, device, SETTINGS, [
		[plant([100.3, 100]), plant([200.3, 100], small)], [animal([100, 100]), animal([200, 100], small)], [],
	]);
	await run(device, sim, ['grid', 'plants', 'animals', 'commit']);
	for (const o of (await readOrgs(core, device, sim)).slice(40, 42)) assertAlmostEquals(o.energy, 100 - 0.2 + 90, 1e-3);
});

Deno.test('classic mate: young start with the fixed starting energy, whatever their size', async () => {
	// Max size 3 clamps the size-4 parents' young to size 3.
	const pair = [
		animal([100, 100], { energy: 170, age: 39, max_age: 300 }),
		animal([103, 100], { energy: 170, age: 39, max_age: 300, hue: 125, sex: MALE }),
	];
	const settings = { ...SETTINGS, animalSizeMutation: 0, animalHueMutation: 0, maxSize: 3 };
	const sim = await simWith(core, device, settings, [[plant([100.4, 100]), plant([103.4, 100])], pair, []]);
	await run(device, sim, ['grid', 'animals', 'commit']);
	const orgs = (await readOrgs(core, device, sim)).slice(40, 70);
	const young = orgs.filter((o) => o.alive && o.age === 0);
	assertEquals(young.map((y) => [y.size, y.energy]), [[3, 33], [3, 33]]);
});

Deno.test('classic mate: young set off on the parent\'s heading at a speed of their own', async () => {
	const pair = [
		animal([100, 100], { energy: 170, age: 39, max_age: 300, vel: moving(1, 0.7) }),
		animal([103, 100], { energy: 170, age: 39, max_age: 300, hue: 125, sex: MALE, vel: moving(1, -2) }),
	];
	const sim = await simWith(core, device, { ...SETTINGS, animalSpeed: 1.3 }, [[plant([100.4, 100]), plant([103.4, 100])], pair, []]);
	await run(device, sim, ['grid', 'animals', 'commit']);
	const orgs = (await readOrgs(core, device, sim)).slice(40, 70);
	const young = orgs.filter((o) => o.alive && o.age === 0);
	// Both young take the heading of the parent that bore them, one of two distinct ones.
	const on = (o) => heading(o.vel).toFixed(5);
	assertEquals(young.length, 2);
	assert(orgs.slice(0, 2).some((p) => young.every((y) => on(y) === on(p))), JSON.stringify(young.map(on)));
	// Screen factor 1: species speed 1.3 ± 0.5.
	assert(young.every((y) => Math.abs(Math.hypot(...y.vel) - 1.3) <= 0.5 + 1e-6), JSON.stringify(young.map((y) => y.vel)));
});

// A fed animal (energy 250 of 260) at [100, 100] would idle at 0.25 × 260 / 250 of its speed 2.
const pace = async (animals, predators = []) => {
	const fed = animal([100, 100], { energy: 250, vel: moving(2) });
	const sim = await simWith(core, device, { ...SETTINGS, animalFear: 30, ...SNAP }, [[], [fed, ...animals], predators]);
	await run(device, sim, ['grid', 'animals']);
	return (await readOrgs(core, device, sim))[40];
};

Deno.test('classic speed: an animal flees a predator at its top speed', async () => {
	const { pos: [x, y] } = await pace([], [animal([120, 100], { hue: 230 })]);
	assertAlmostEquals(Math.hypot(x - 100, y - 100), 2, 1e-4);
});

Deno.test('classic speed: a female heads for a male at her top speed until within keeping distance', async () => {
	assertAlmostEquals((await pace([animal([130, 100], { age: 5, sex: MALE })])).pos[0], 102, 1e-4);
	const close = await pace([animal([100 + core.KEEP - 1, 100], { age: 5, sex: MALE })]);
	assertAlmostEquals(close.pos[0], 100 + 2 * 0.25 * 260 / 250, 1e-4);
});

Deno.test('classic partner: within keeping distance the animal takes its partner\'s heading', async () => {
	const her = animal([100, 100], { energy: 250, vel: moving(1) });
	const him = animal([100 + core.KEEP - 1, 100], { age: 5, sex: MALE, vel: moving(1, 1.2) });
	const sim = await simWith(core, device, { ...SETTINGS, ...SNAP }, [[], [her, him], []]);
	await run(device, sim, ['grid', 'animals']);
	assertAlmostEquals(heading((await readOrgs(core, device, sim))[40].vel), 1.2, 1e-4);
});

Deno.test('classic turn: each species turns no tighter than its own turning radius', async () => {
	// Hungry and at full speed 1, each heads east with its food 30 px south: radius 20 turns 1/20 rad, radius 10 turns 1/10.
	const sim = await simWith(core, device, { ...SETTINGS, animalTurnRadius: 20, predatorTurnRadius: 10 }, [
		[plant([100, 130])],
		[animal([100, 100], { vel: moving(1), energy: 50 }), animal([250, 130], { age: 5 })],
		[animal([250, 100], { hue: 230, vel: moving(1) })],
	]);
	await run(device, sim, ['grid', 'animals', 'predators']);
	const orgs = await readOrgs(core, device, sim);
	assertAlmostEquals(heading(orgs[40].vel), 1 / 20, 1e-5);
	assertAlmostEquals(heading(orgs[70].vel), 1 / 10, 1e-5);
});

Deno.test('classic turn: food inside the turning circle is reached, not orbited forever', async () => {
	// Speed 1 on a 2 px turning radius; the plant sits at that circle's centre.
	const sim = await simWith(core, device, { ...SETTINGS, animalTurnRadius: 2 }, [
		[plant([100, 102])], [animal([100, 100], { vel: moving(1), energy: 50 })], [],
	]);
	await run(device, sim, ['grid', 'plants', 'animals', 'commit'], 30);
	assertEquals((await readOrgs(core, device, sim))[0].alive, 0);
});

Deno.test('classic roam: without prey, twin consumers spiral alike but wander apart, a little each frame', async () => {
	const headings = async (spiral) => {
		const twins = [animal([50, 50], { vel: moving(0.5) }), animal([250, 150], { vel: moving(0.5) })];
		const sim = await simWith(core, device, { ...SETTINGS, spiral }, [[], twins, []]);
		await run(device, sim, ['grid', 'animals']);
		return (await readOrgs(core, device, sim)).slice(40, 42).map((o) => heading(o.vel));
	};
	const [a, b] = await headings(100);
	assert(a !== 0 && a === b, `${a} ${b}`);
	const [c, d] = await headings(0);
	assert(c !== d && Math.abs(c) <= core.WANDER && Math.abs(d) <= core.WANDER, `${c} ${d}`);
	// Between, each turn is a blend: a quarter of the spiral's, three quarters of a drift.
	const [e, f] = await headings(25);
	for (const h of [e, f]) assert(e !== f && Math.abs(h - a / 4) <= 0.75 * core.WANDER + 1e-6, `${e} ${f} ${a}`);
});

Deno.test('classic seed: consumers start with the fixed starting energy and a rolled speed', () => {
	const v = { ...core.defaults(), model: 'classic', animalCap: 300, predatorCap: 100, animalStartEnergy: 33, animalSpeed: 1.3 };
	const [, animals] = core.seedPopulation(v, [300, 200]);
	assert(animals.every((o) => o.energy === 33));
	// Screen factor 1: species speed 1.3 ± 0.5.
	const speeds = animals.map((o) => Math.hypot(...o.vel));
	assert(speeds.every((s) => s >= 0.8 - 1e-9 && s <= 1.8 + 1e-9) && new Set(speeds).size > 1, JSON.stringify(speeds.slice(0, 5)));
});

Deno.test('model: each model\'s species rows carry only its own energy settings', () => {
	const rows = (model) => core.speciesRows({ ...core.defaults(), model })[1];
	const pick = ({ capacity, start_share, bite_share, repro_share, max_energy, start_energy, bite, repro }) =>
		[capacity, start_share, bite_share, repro_share, max_energy, start_energy, bite, repro];
	const d = core.defaults();
	assertEquals(pick(rows('classic')), [0, 0, 0, 0, d.animalMaxEnergy, d.animalStartEnergy, d.animalBite, d.animalRepro]);
	assertEquals(pick(rows('e=m*a')), [d.animalCapacity, d.animalStartShare, d.animalBiteShare, d.animalReproShare, 0, 0, 0, 0]);
});

Deno.test('model: e=m*a by default; switching restarts the run; each model shows only its own settings', () => {
	const d = core.defaults();
	assertEquals(d.model, 'e=m*a');
	assert(core.changeEffect(d, { ...d, model: 'classic' }).has('restart'));
	const own = (model) => core.SETTINGS.filter((s) => s.model === model).map((s) => s.id.replace(/^(animal|predator)/, '')).sort();
	const twice = (xs) => xs.flatMap((x) => [x, x]).sort();
	assertEquals(own('classic'), twice(['Bite', 'MaxEnergy', 'MoveEnergy', 'Repro', 'Speed', 'StartEnergy', 'TurnRadius']));
	assertEquals(own('e=m*a'), [...twice(['BiteShare', 'Capacity', 'Drag', 'FullMass', 'ReproShare', 'RestCost', 'RoamShare', 'StartShare', 'Thrust', 'WorkCost']), 'speedCap'].sort());
	const speed = core.SETTINGS.find((s) => s.id === 'animalSpeed');
	const radius = core.SETTINGS.find((s) => s.id === 'radius');
	assertEquals([core.inModel(speed, 'classic'), core.inModel(speed, 'e=m*a')], [true, false]);
	assertEquals([core.inModel(radius, 'classic'), core.inModel(radius, 'e=m*a')], [true, true]);
});
