import { assert, assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readOrgs, readTexture, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();

const target = device.createTexture({ size: [80, 80], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });

// One frame of `sim` drawn at scale 2 into an 80 px trail, read back.
function drawOnce(sim, look) {
	const renderer = new core.Renderer(device, 'rgba8unorm', false);
	renderer.resize([80, 80]);
	renderer.attach(sim);
	renderer.setLook({ ...core.defaults(), fade: 1, ...look }, 2);
	const encoder = device.createCommandEncoder();
	renderer.draw(encoder, target.createView());
	device.queue.submit([encoder.finish()]);
	return readTexture(device, renderer.trail, renderer.size);
}

const lit = (rgba) => rgba[0] + rgba[1] + rgba[2];

Deno.test('fade: a float trail faded at 0.02 reaches true black', async () => {
	const renderer = new core.Renderer(device, 'rgba8unorm', false);
	await renderer.check();
	renderer.resize([4, 4]);
	renderer.setLook({ ...core.defaults(), fade: 0.02 }, 1);
	const encoder = device.createCommandEncoder();
	const pass = encoder.beginRenderPass({ colorAttachments: [{ view: renderer.trailView, loadOp: 'clear', clearValue: [1, 1, 1, 1], storeOp: 'store' }] });
	for (let f = 0; f < 2000; f++) renderer.fade(pass);
	pass.end();
	device.queue.submit([encoder.finish()]);
	const at = await readTexture(device, renderer.trail, renderer.size);
	assertEquals(at(2, 2).slice(0, 3), [0, 0, 0]);
});

Deno.test('paint: a live animal leaves colour; a hidden plant leaves none until shown', async () => {
	const world = [40, 40];
	const plant = { pos: [30, 30], prev: [30, 30], size: 3, max_size: 3, hue: 200, max_age: 1e6 };
	const animal = { pos: [10, 10], prev: [10, 10], size: 3, max_size: 3, hue: 80, energy: 40, max_age: 1e6 };
	const sim = await simWith(core, device, { plantCap: 4, animalCap: 2, predatorCap: 2, radius: 13 }, [[plant], [animal], []], world);
	await run(device, sim, ['grid']);
	let at = await drawOnce(sim, { showPlants: false });
	assert(lit(at(20, 20)) > 0, 'animal not painted');
	assertEquals(lit(at(60, 60)), 0);
	at = await drawOnce(sim, { showPlants: true, blend: 'normal', colour: 'solid' });
	assert(lit(at(60, 60)) > 0, 'plant not painted');
});

Deno.test('paint: the hue shift turns every painted colour, and no stored hue', async () => {
	// A red animal (hue 0) paints red; shifted by 120°, it paints green.
	const animal = { pos: [10, 10], prev: [10, 10], size: 3, max_size: 3, hue: 0, energy: 40, max_age: 1e6 };
	const sim = await simWith(core, device, { plantCap: 4, animalCap: 2, predatorCap: 2, radius: 13 }, [[], [animal], []], [40, 40]);
	await run(device, sim, ['grid']);
	const [r0, g0] = (await drawOnce(sim, { colour: 'solid', blend: 'normal' }))(20, 20);
	assert(r0 > g0, `unshifted ${r0}, ${g0}`);
	const [r1, g1] = (await drawOnce(sim, { colour: 'solid', blend: 'normal', hueShift: 120 }))(20, 20);
	assert(g1 > r1, `shifted ${r1}, ${g1}`);
	assertEquals((await readOrgs(core, device, sim))[sim.rows[1].base].hue, 0);
});

Deno.test('marks: a kill flashes only when kill marks are on', async () => {
	const world = [40, 40];
	const predator = { pos: [10, 10], prev: [10, 10], size: 3, max_size: 3, hue: 250, energy: 100, max_age: 1e6, age: 19, focus: core.NONE };
	const prey = { pos: [10.4, 10], prev: [10.4, 10], size: 3, max_size: 3, hue: 130, energy: 200, max_age: 1e6, age: 5, focus: core.NONE };
	const values = { plantCap: 4, animalCap: 2, predatorCap: 2, radius: 13, predatorDietHue: 3, foodHueOffset: 120 };
	const ring = async (markKills) => {
		const sim = await simWith(core, device, values, [[], [prey], [predator]], world);
		await run(device, sim, ['grid', 'plants', 'animals', 'predators', 'commit']);
		const at = await drawOnce(sim, { blend: 'normal', markKills });
		return lit(at(20 + 16, 20));
	};
	assert(await ring(true) > 0, 'no flash with kill marks on');
	assertEquals(await ring(false), 0);
});

Deno.test('paint: crossing an edge with speed → width draws no screen-sized disc', async () => {
	const world = [40, 40];
	const animal = { pos: [1, 10], prev: [39, 10], size: 3, max_size: 3, hue: 80, energy: 40, max_age: 1e6 };
	const sim = await simWith(core, device, { plantCap: 4, animalCap: 2, predatorCap: 2, radius: 13 }, [[], [animal], []], world);
	await run(device, sim, ['grid']);
	const at = await drawOnce(sim, { speedScale: 2 });
	assert(lit(at(2, 20)) > 0, 'animal not painted');
	assertEquals(lit(at(60, 60)), 0);
});

Deno.test('paint: speed → width is the size a stroke reaches at full speed, from body size at rest', async () => {
	// Size 3 at scale 2 is a 6 px radius. e=m*a's full speed is thrust ÷ drag, 2 px here; classic's, each one's own.
	const radiusAt = async (prev, speedScale, values = {}, vel = [0, 0]) => {
		const animal = { pos: [20, 10], prev, vel, size: 3, max_size: 3, hue: 80, energy: 40, max_age: 1e6 };
		const sim = await simWith(core, device, { plantCap: 4, animalCap: 2, predatorCap: 2, radius: 13, animalThrust: 1, animalDrag: 0.5, ...values },
			[[], [animal], []], [40, 40]);
		await run(device, sim, ['grid']);
		const at = await drawOnce(sim, { speedScale, colour: 'solid', blend: 'normal' });
		return [1, 4, 8, 11, 15].filter((dy) => lit(at(39, 20 + dy)) > 0).length;
	};
	assertEquals(core.defaults().speedScale, 1);
	assertEquals(await radiusAt([18, 10], 2), 4, 'full speed at 2: twice the size');
	assertEquals(await radiusAt([19, 10], 2), 3, 'half speed at 2: 1.5 times');
	assertEquals(await radiusAt([18, 10], 0.5), 1, 'full speed at 0.5: half the size');
	assertEquals(await radiusAt([20, 10], 2), 2, 'at rest: body size');
	assertEquals(await radiusAt([18, 10], 2, { model: 'classic' }, [4, 0]), 3, 'classic at half its own speed, at 2: 1.5 times');
});

Deno.test('paint: a shown plant painted frame after frame settles at half its colour, or 60% without additive blend', async () => {
	const world = [40, 40];
	const plant = { pos: [30, 30], prev: [30, 30], size: 3, max_size: 3, hue: 200, max_age: 1e6 };
	const sim = await simWith(core, device, { plantCap: 4, animalCap: 2, predatorCap: 2, radius: 13 }, [[plant], [], []], world);
	await run(device, sim, ['grid']);
	// The half-float trail rounds each frame's fade, dragging the value down more as the fade shrinks.
	const cases = [['additive', 0.03, 0.5, 0.015], ['normal', 0.03, 0.6, 0.015], ['normal', 0.2, 0.6, 0.015], ['additive', 0.005, 0.5 * (1 - 0.995 ** 400), 0.04]];
	for (const [blend, fade, settle, tolerance] of cases) {
		const renderer = new core.Renderer(device, 'rgba8unorm', false);
		renderer.resize([80, 80]);
		renderer.attach(sim);
		renderer.setLook({ ...core.defaults(), fade, blend, showPlants: true }, 2);
		for (let f = 0; f < 400; f++) {
			const encoder = device.createCommandEncoder();
			renderer.draw(encoder, target.createView());
			device.queue.submit([encoder.finish()]);
		}
		const brightest = Math.max(...(await readTexture(device, renderer.trail, renderer.size))(60, 60).slice(0, 3));
		assertAlmostEquals(brightest, settle, tolerance, `${blend} at fade ${fade}: a plant settled at ${brightest}`);
	}
});

Deno.test('present: HDR shows exposure × trail uncapped, only on an HDR display with HDR on', async () => {
	const shown = async (display, hdr) => {
		const renderer = new core.Renderer(device, 'rgba16float', display);
		await renderer.check();
		renderer.resize([4, 4]);
		renderer.setLook({ ...core.defaults(), exposure: 1.5, hdr }, 1);
		const screen = device.createTexture({ size: [4, 4], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
		const encoder = device.createCommandEncoder();
		encoder.beginRenderPass({ colorAttachments: [{ view: renderer.trailView, loadOp: 'clear', clearValue: [3, 3, 3, 1], storeOp: 'store' }] }).end();
		renderer.present(encoder, screen.createView());
		device.queue.submit([encoder.finish()]);
		return (await readTexture(device, screen, [4, 4]))(2, 2)[0];
	};
	const sdr = 1 - Math.exp(-1.5 * 3);
	assertAlmostEquals(await shown(true, true), 1.5 * 3, 0.01);
	assertAlmostEquals(await shown(true, false), sdr, 0.01);
	assertAlmostEquals(await shown(false, true), sdr, 0.01);
	assertEquals(core.defaults().hdr, true);
});
