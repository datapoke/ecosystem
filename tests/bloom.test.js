import { assert, assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readTexture, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();

// One animal, a 6 px disc at the centre of a 128 px canvas, presented in linear HDR so faint glow reads back.
async function shown(look) {
	const animal = { pos: [32, 32], prev: [32, 32], size: 3, max_size: 3, hue: 80, energy: 40, max_age: 1e6 };
	const sim = await simWith(core, device, { plantCap: 4, animalCap: 2, predatorCap: 2, radius: 13 }, [[], [animal], []], [64, 64]);
	await run(device, sim, ['grid']);
	const renderer = new core.Renderer(device, 'rgba16float', true);
	await renderer.check();
	renderer.resize([128, 128]);
	renderer.attach(sim);
	renderer.setLook({ ...core.defaults(), fade: 1, hdr: true, colour: 'solid', blend: 'normal', ...look }, 2);
	const screen = device.createTexture({ size: [128, 128], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
	const encoder = device.createCommandEncoder();
	renderer.draw(encoder, screen.createView());
	device.queue.submit([encoder.finish()]);
	const at = await readTexture(device, screen, [128, 128]);
	return (dx) => at(64 + dx, 64).slice(0, 3).reduce((a, b) => a + b);
}

Deno.test('bloom: on by default, at XYScope\'s intensity, gamma and radius of 1', () => {
	const d = core.defaults();
	assertEquals([d.bloom, d.bloomGamma, d.bloomRadius], [1, 1, 1]);
});

Deno.test('bloom: a glow spreads around a bright spot and never dims the spot itself', async () => {
	const [off, on] = [await shown({ bloom: 0 }), await shown({ bloom: 1 })];
	assertEquals(off(20), 0);
	assert(on(20) > 0, 'no glow 20 px off');
	assertAlmostEquals(on(0), off(0), 1e-3);
});

Deno.test('bloom: a wider radius reaches farther', async () => {
	const [narrow, wide] = [await shown({ bloom: 1, bloomRadius: 1 }), await shown({ bloom: 1, bloomRadius: 2 })];
	assertEquals(narrow(50), 0);
	assert(wide(50) > 0, 'no glow 50 px off at radius 2');
});

Deno.test('bloom: a higher gamma keeps dim light from glowing', async () => {
	const [soft, punchy] = [await shown({ bloom: 1, bloomGamma: 1 }), await shown({ bloom: 1, bloomGamma: 3 })];
	assert(punchy(14) < soft(14), `${punchy(14)} ≥ ${soft(14)}`);
});
