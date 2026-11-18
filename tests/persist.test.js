import { assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readOrgs, readU32, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();

const values = { ...core.defaults(), plantCap: 300, animalCap: 120, predatorCap: 40, radius: 30 };
const world = [370, 222];
const alive = (orgs, { base, cap }) => orgs.slice(base, base + cap).filter((o) => o.alive)
	.map(({ focus: _p, focus_gen: _g, gen: _n, ...kept }) => kept);

Deno.test('snapshot: a resumed sim holds the same live organisms, frame and seed, with every other slot free', async () => {
	const sim = await simWith(core, device, values, core.seedPopulation(values, world), world);
	await run(device, sim, core.PASSES, 37);
	const snap = structuredClone(await sim.snapshot());
	const copy = new core.Sim(device);
	copy.resume(values, world, snap);
	assertEquals([copy.frame, copy.seed], [37, 777]);
	const [before, after] = [await readOrgs(core, device, sim), await readOrgs(core, device, copy)];
	const counters = await readU32(device, copy.counters);
	for (const [s, row] of sim.rows.entries()) {
		assertEquals(alive(after, row), alive(before, row), `species ${s}`);
		assertEquals(counters[core.FREE + s], row.cap - alive(before, row).length, `species ${s}`);
	}
	assertEquals(after.every((o) => o.focus === core.NONE), true);
});

Deno.test('snapshot: a run saved under another organism layout is not resumed', async () => {
	const sim = await simWith(core, device, values, core.seedPopulation(values, world), world);
	const snap = await sim.snapshot();
	assertEquals(core.resumable(snap), snap);
	assertEquals(core.resumable({ ...snap, layout: 'struct Org {}' }), null);
	assertEquals(core.resumable({ ...snap, hueOffset: undefined }), null);
	assertEquals(core.resumable({ frame: 9, seed: 1, species: snap.species }), null);
	assertEquals(core.resumable(undefined), null);
});
