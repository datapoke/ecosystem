import { assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readOrgs, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();
const WORLD = [370, 222];

/** A seeded uniform random in [0, 1), so two runs start alike. */
function seeded(seed) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const at = (model, startSize) => ({ ...core.defaults(), model, plantCap: 40, animalCap: 20, predatorCap: 10, startSize });

Deno.test('start size: sizes count in start sizes', () => {
	const [one, two] = [1, 2].map((s) => core.speciesRows(at('e=m*a', s)));
	for (const k of [0, 1, 2]) {
		for (const key of ['size_mut', 'mate_size']) assertEquals(two[k][key], one[k][key] * 2, `${k} ${key}`);
	}
	for (const k of [1, 2]) assertEquals(two[k].diet_size, one[k].diet_size * 2);
	const [p1, p2] = [1, 2].map((s) => core.paramsFor(at('e=m*a', s), WORLD, 0, 0));
	assertEquals([p2.min_size, p2.max_size, p2.size_unit], [p1.min_size * 2, p1.max_size * 2, 2]);
});

Deno.test('start size: doubling it seeds the same world with every body twice the size', () => {
	const [one, two] = [1, 2].map((s) => core.seedPopulation(at('e=m*a', s), WORLD, seeded(7)));
	for (const k of [0, 1, 2]) {
		assertEquals(two[k].map((o) => o.pos), one[k].map((o) => o.pos));
		assertEquals(two[k].map((o) => o.size), one[k].map((o) => o.size * 2));
	}
	assertEquals(two[1].map((o) => o.energy), one[1].map((o) => o.energy * 4));
});

for (const model of ['e=m*a', 'classic']) {
	Deno.test(`start size (${model}): a lone animal and its plant live as they would at start size 1`, async () => {
		const live = async (startSize) => {
			const v = at(model, startSize);
			const [plants, animals] = core.seedPopulation(v, WORLD, seeded(41));
			const sim = await simWith(core, device, v, [plants.slice(0, 1), animals.slice(0, 1), []], WORLD);
			await run(device, sim, core.PASSES, 400);
			return (await readOrgs(core, device, sim)).filter((o) => o.alive);
		};
		const [one, two] = [await live(1), await live(2)];
		assertEquals(two.map((o) => o.pos), one.map((o) => o.pos));
		assertEquals(two.map((o) => o.size), one.map((o) => o.size * 2));
		assertEquals(two.map((o) => o.energy), one.map((o) => o.energy * (model === 'e=m*a' ? 4 : 1)));
	});
}

Deno.test('start size: a seed lands as far from its parent, in start sizes, at any start size', async () => {
	const sow = async (startSize) => {
		const plant = (pos) => ({ pos, prev: pos, size: 6 * startSize, max_size: 6 * startSize, hue: 10, max_age: 1e6 });
		const v = { ...at('e=m*a', startSize), plantSpread: 3, plantScatter: 0, plantHueMutation: 0, plantSizeMutation: 0, maxSize: 10 };
		const sim = await simWith(core, device, v, [[plant([100, 100]), plant([101, 100])], [], []], WORLD);
		await run(device, sim, ['grid', 'plants', 'commit']);
		return (await readOrgs(core, device, sim)).filter((o) => o.alive && o.age === 0).map((o) => o.pos);
	};
	const one = await sow(1);
	assertEquals(one.length, 1);
	assertEquals(await sow(2), one);
});

Deno.test('e=m*a: a creature accelerates alike at any size, as full as it is', async () => {
	const velocity = async (size) => {
		const v = { ...core.defaults(), plantCap: 4, animalCap: 2, predatorCap: 2, maxSize: 10, animalRoamShare: 1 };
		const fullness = 0.6 * core.speciesRows(v)[1].capacity;
		const animal = { pos: [100, 100], prev: [100, 100], vel: [0, 0], size, max_size: size, hue: 80, energy: fullness * size * size, max_age: 1e6, age: 5 };
		const sim = await simWith(core, device, v, [[], [animal], []], WORLD);
		await run(device, sim, ['grid', 'animals'], 5);
		return (await readOrgs(core, device, sim))[sim.rows[1].base].vel;
	};
	const [small, large] = [await velocity(0.7), await velocity(3)];
	assertAlmostEquals(large[0], small[0], 1e-5);
	assertAlmostEquals(large[1], small[1], 1e-5);
});
