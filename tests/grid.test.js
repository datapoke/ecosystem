import { assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readOrgs, readU32, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();

function scatter(n, world, random) {
	return Array.from({ length: n }, () => ({ pos: [random() * world[0], random() * world[1]] }));
}

function lcg(seed) {
	let s = seed;
	return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

async function checkGrid(world, radius, counts, caps) {
	const r = lcg(99);
	const population = counts.map((n) => scatter(n, world, r));
	const sim = await simWith(core, device, { radius, plantCap: caps[0], animalCap: caps[1], predatorCap: caps[2] }, population, world);
	await run(device, sim, ['grid']);
	const p = sim.params;
	const n = p.cells * 3;
	const start = await readU32(device, sim.cellStart);
	const sorted = await readU32(device, sim.sorted);
	const cellW = world[0] / p.grid[0];
	const cellH = world[1] / p.grid[1];
	const expected = new Map();
	let total = 0;
	population.forEach((list, s) => list.forEach((o, k) => {
		const cx = Math.min(Math.floor(o.pos[0] / cellW), p.grid[0] - 1);
		const cy = Math.min(Math.floor(o.pos[1] / cellH), p.grid[1] - 1);
		const c = s * p.cells + cy * p.grid[0] + cx;
		expected.set(sim.rows[s].base + k, c);
		total++;
	}));
	assertEquals(start[n], total);
	for (const [i, c] of expected) {
		const members = Array.from(sorted.slice(start[c], start[c + 1]));
		if (!members.includes(i)) throw new Error(`organism ${i} missing from cell ${c}`);
	}
}

Deno.test('grid: every live organism lands in the cell its position names', async () => {
	await checkGrid([370, 222], 37, [200, 90, 33], [300, 150, 80]);
});

Deno.test('grid: the scan carries across blocks on a 4K world at the 8 px floor', async () => {
	await checkGrid([3840, 2160], 8, [5000, 3000, 1000], [6000, 3500, 1500]);
});

Deno.test('grid: a shrinking window wraps organisms outside it back in', async () => {
	const sim = await simWith(core, device, { radius: 37, plantCap: 6, animalCap: 2, predatorCap: 2 }, [[{ pos: [300, 150] }, { pos: [20, 30] }], [], []]);
	sim.resize([200, 120]);
	await run(device, sim, ['grid']);
	const orgs = await readOrgs(core, device, sim);
	assertEquals(orgs[0].pos, [100, 30]);
	assertEquals(orgs[1].pos, [20, 30]);
	const start = await readU32(device, sim.cellStart);
	const sorted = await readU32(device, sim.sorted);
	// 40 px cells on the 200 x 120 world: (100, 30) is column 2, row 0.
	const cell = 2;
	assertEquals(Array.from(sorted.slice(start[cell], start[cell + 1])), [0]);
});
