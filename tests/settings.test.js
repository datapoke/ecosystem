import { assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { loadCore } from './harness.js';

const core = await loadCore();
const setting = (id) => core.SETTINGS.find((s) => s.id === id);

Deno.test('normalize: out-of-range numbers clamp, blanks keep the previous value, capacities are whole', () => {
	assertEquals(core.normalize(setting('radius'), '3', 41), 8);
	assertEquals(core.normalize(setting('radius'), '', 41), 41);
	assertEquals(core.normalize(setting('foodHueOffset'), '120', 180), 120);
	assertEquals(core.normalize(setting('foodHueOffset'), '400', 120), 120);
	assertEquals(core.normalize(setting('spiral'), '150', 30), 100);
	assertEquals(core.normalize(setting('spiral'), '37.6', 30), 37);
	assertEquals(core.normalize(setting('animalCap'), '1234.9', 7), 1234);
	assertEquals(core.normalize(setting('searchBudget'), '40.7', 64), 40);
	assertEquals(core.normalize(setting('plantCap'), '3000000', 7), setting('plantCap').max);
	assertEquals(core.normalize(setting('stroke'), 'sparkles', 'dots'), 'dots');
	assertEquals(core.normalize(setting('markBirths'), true, false), true);
});

Deno.test('normalize: an energy share stays above zero, so newborns, meals and matings carry energy', () => {
	for (const id of ['animalStartShare', 'animalBiteShare', 'animalReproShare']) {
		assertEquals(core.normalize(core.SETTINGS.find((s) => s.id === id), '0', 0.3), 0.01, id);
	}
});

Deno.test('reset: defaults() holds every default, fresh each call, and resetting changed values restarts', () => {
	const changed = Object.fromEntries(core.SETTINGS.map((s) => [s.id,
		typeof s.def === 'boolean' ? !s.def : s.options ? s.options.find((o) => o !== s.def) : s.def + 3]));
	const d = core.defaults();
	for (const s of core.SETTINGS) {
		assertEquals(d[s.id], s.def);
		if (changed[s.id] === s.def) throw new Error(`${s.id} did not change`);
	}
	d.radius = 99;
	assertEquals(core.defaults().radius, 128);
	assertEquals(core.changeEffect(changed, core.defaults()).has('restart'), true);
});

Deno.test('defaults: breeding off, a fade of 0.05, an exposure of 1 and roaming all wander', () => {
	const d = core.defaults();
	assertEquals([d.breed, d.fade, d.exposure, d.spiral], [false, 0.05, 1, 0]);
});

Deno.test('dials: the spiral share is a slider read out as its wander and spiral percentages', () => {
	assertEquals(setting('spiral').dial(30), '70 / 30');
	assertEquals(setting('hueShift').dial(90), '90°');
});

Deno.test('apply stage: a change reports every effect its rows declare', () => {
	const d = core.defaults();
	const effects = (next) => [...core.changeEffect(d, next)].sort();
	assertEquals(effects({ ...d, predatorCap: 77 }), ['restart']);
	assertEquals(effects({ ...d, resolution: 0.5 }), ['resize']);
	assertEquals(effects({ ...d, radius: 37 }), ['live']);
	assertEquals(effects({ ...d, startSize: 7.5 }), ['restart']);
	assertEquals(effects({ ...d, foodHueOffset: 180 }), ['live']);
	assertEquals(effects({ ...d, spiral: 100 }), ['live']);
	assertEquals(effects({ ...d, predatorCap: 77, resolution: 0.5, fade: 0.3 }), ['live', 'resize', 'restart']);
	assertEquals(effects({ ...d }), []);
});

Deno.test('capacity: the largest capacities fit one storage binding and one dispatch', () => {
	const max = (id) => setting(id).max;
	const total = max('plantCap') + max('animalCap') + max('predatorCap');
	assertEquals(total * core.ORG.size <= 128 * 1024 * 1024, true);
	assertEquals(Math.ceil(total / 64) <= 65535, true);
});

Deno.test('canvas: device size respects the texture limit and never reaches zero', () => {
	assertEquals(core.canvasSize(1280, 720, 2, 0.5, 8192), [1280, 720]);
	assertEquals(core.canvasSize(5120, 1440, 2, 1, 8192), [8192, 2304]);
	assertEquals(core.canvasSize(1, 1, 1, 0.25, 8192), [1, 1]);
});

Deno.test('load: the page module imports where WebGPU is missing', async () => {
	const names = ['GPUBufferUsage', 'GPUTextureUsage', 'GPUMapMode'];
	const saved = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
	names.forEach((n) => delete globalThis[n]);
	try {
		const fresh = await loadCore('no-webgpu');
		assertEquals(typeof fresh.Sim, 'function');
	} finally {
		names.forEach((n, i) => Object.defineProperty(globalThis, n, saved[i]));
	}
});

Deno.test('worldSize: every viewport gets a world of 3840 × 2160 in area, in the viewport\'s shape', () => {
	assertEquals(core.worldSize(1920, 1080), [3840, 2160]);
	assertEquals(core.worldSize(3840, 2160), [3840, 2160]);
	const [w, h] = core.worldSize(1440, 900);
	assertAlmostEquals(w * h, 3840 * 2160, 1e-6);
	assertAlmostEquals(w / h, 1440 / 900, 1e-12);
	assertEquals(core.worldSize(0, 0).every((d) => d >= 1), true);
});

Deno.test('defaults: 20,000 of each species on a touch-first device, 100,000 elsewhere', async () => {
	const caps = (d) => [d.plantCap, d.animalCap, d.predatorCap];
	assertEquals(caps(core.defaults()), [100000, 100000, 100000]);
	globalThis.matchMedia = (query) => ({ matches: query === '(pointer: coarse)' });
	try {
		assertEquals(caps((await loadCore('coarse')).defaults()), [20000, 20000, 20000]);
	} finally {
		delete globalThis.matchMedia;
	}
});
