// Loads the page's core module and a GPU device for the tests.

const PAGE = new URL('../ecosystem.html', import.meta.url);

/** The core module; a distinct `tag` loads a fresh copy instead of the cached one. */
export async function loadCore(tag = '') {
	const html = await Deno.readTextFile(PAGE);
	const match = html.match(/<script type="module" id="core">([\s\S]*?)<\/script>/);
	if (!match) throw new Error('ecosystem.html has no <script type="module" id="core">');
	return import('data:text/javascript,' + encodeURIComponent(`${match[1]}\n// ${tag}`));
}

export async function gpu() {
	const adapter = await navigator.gpu.requestAdapter();
	if (!adapter) throw new Error('no WebGPU adapter');
	const device = await adapter.requestDevice();
	device.addEventListener('uncapturederror', (e) => {
		throw new Error(`WebGPU: ${e.error.message}`);
	});
	return device;
}

// Copy a GPU resource into a mappable buffer and return its bytes.
async function readBack(device, size, copy) {
	const staging = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	const encoder = device.createCommandEncoder();
	copy(encoder, staging);
	device.queue.submit([encoder.finish()]);
	await staging.mapAsync(GPUMapMode.READ);
	const bytes = staging.getMappedRange().slice(0);
	staging.destroy();
	return bytes;
}

export function readBuffer(device, buffer) {
	return readBack(device, buffer.size, (encoder, staging) => encoder.copyBufferToBuffer(buffer, 0, staging, 0, buffer.size));
}

/** An rgba16float texture as `(x, y) => [r, g, b, a]`. */
export async function readTexture(device, texture, [w, h]) {
	const bytesPerRow = Math.ceil((w * 8) / 256) * 256;
	const bytes = await readBack(device, bytesPerRow * h, (encoder, buffer) =>
		encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [w, h]));
	const all = new Float16Array(bytes);
	return (x, y) => Array.from(all.slice((y * bytesPerRow) / 2 + x * 4, (y * bytesPerRow) / 2 + x * 4 + 4));
}

/** A Sim on a small world with test settings; `population` is one array of partial orgs per species. */
export async function simWith(core, device, overrides, population, world = [370, 222]) {
	const sim = new core.Sim(device);
	await sim.check();
	sim.seed = 777;
	sim.restart({ ...core.defaults(), ...overrides }, world, population);
	return sim;
}

/** The index, in u32s, of the locks word naming the hunter that claims slot `prey`. */
export const huntedWord = (core, prey) => prey * core.LOCK_WORDS + core.LOCK.hunted;

/**
 * Mark slot `prey` as claimed by `hunter`, as a hunter's search does.
 * The hunter's focus is left as it is, so a commit pass clears a claim it does not target.
 */
export function huntedBy(core, device, sim, prey, hunter) {
	device.queue.writeBuffer(sim.locks, huntedWord(core, prey) * 4, Uint32Array.of(hunter + 1));
}

export async function run(device, sim, passes, frames = 1) {
	for (let f = 0; f < frames; f++) {
		const encoder = device.createCommandEncoder();
		sim.step(encoder, passes);
		device.queue.submit([encoder.finish()]);
	}
	await device.queue.onSubmittedWorkDone();
}

export async function readOrgs(core, device, sim) {
	const view = new DataView(await readBuffer(device, sim.orgs));
	return Array.from({ length: sim.total }, (_, i) => core.ORG.unpack(view, i * core.ORG.size));
}

export async function readU32(device, buffer) {
	return new Uint32Array(await readBuffer(device, buffer));
}
