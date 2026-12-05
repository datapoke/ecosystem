import { assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();

Deno.test('census: a read that a restart overtook is ignored', async () => {
	const sim = await simWith(core, device, { plantCap: 9, animalCap: 5, predatorCap: 3 }, [[{ pos: [1, 1] }], [], []]);
	await run(device, sim, ['grid']);
	const census = new core.Census(device);
	let encoder = device.createCommandEncoder();
	let ticket = census.capture(encoder, sim);
	assertEquals(census.capture(device.createCommandEncoder(), sim), null);
	device.queue.submit([encoder.finish()]);
	assertEquals(await census.collect(ticket), [1, 0, 0]);
	encoder = device.createCommandEncoder();
	ticket = census.capture(encoder, sim);
	device.queue.submit([encoder.finish()]);
	census.restarted();
	assertEquals(await census.collect(ticket), null);
});

Deno.test('frame rate: frames drawn per second, recounted each second, zero until the first second ends', () => {
	const rate = new core.FrameRate();
	const at = (hz, from, frames) => Array.from({ length: frames }, (_, k) => from + k * 1000 / hz);
	const first = at(120, 5000, 120).map((t) => rate.tick(t));
	assertEquals(first.every((fps) => fps === 0), true);
	assertEquals(rate.tick(6000), 120);
	for (const t of at(50, 6020, 50)) rate.tick(t);
	assertEquals(rate.fps, 50);
});

Deno.test('canvas: a float canvas with extended tone mapping, or the preferred format where floats are refused', () => {
	const canvas = (refuseFloat) => ({
		configured: [],
		configure(c) {
			if (refuseFloat && c.format === 'rgba16float') throw new TypeError('rgba16float is not yet supported');
			this.configured.push(c);
		},
	});
	const hdr = canvas(false);
	assertEquals(core.configureCanvas(hdr, device, 'bgra8unorm'), 'rgba16float');
	assertEquals(hdr.configured, [{ device, format: 'rgba16float', alphaMode: 'opaque', toneMapping: { mode: 'extended' } }]);
	const sdr = canvas(true);
	assertEquals(core.configureCanvas(sdr, device, 'bgra8unorm'), 'bgra8unorm');
	assertEquals(sdr.configured, [{ device, format: 'bgra8unorm', alphaMode: 'opaque' }]);
});
