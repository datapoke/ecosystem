import { assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readBuffer } from './harness.js';

const core = await loadCore();
const device = await gpu();

Deno.test('every shader compiles', async () => {
	device.pushErrorScope('validation');
	await new core.Sim(device).check();
	const error = await device.popErrorScope();
	if (error) throw new Error(error.message);
});

Deno.test('Params packs to the layout the GPU reads', async () => {
	const { PARAMS, paramsFor, defaults } = core;
	const v = { ...defaults(), radius: 37, animalFear: 3, predatorRange: 19, animalRange: 17, plantCap: 11, animalCap: 7, predatorCap: 5, animalHueTolerance: 6.5, foodHueOffset: 99, searchBudget: 23, predatorDietHue: 2.5, plantSizeTolerance: 0.5, plantScatter: 0.25, predatorHueMutation: 3.5 };
	const p = paramsFor(v, [370, 222], 41, 12345);
	const module = device.createShaderModule({ code: core.SPECIES.wgsl + PARAMS.wgsl + `
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> out: array<f32>;
@compute @workgroup_size(1) fn main() {
  out[0] = params.world.x; out[1] = f32(params.grid.y); out[2] = params.radius; out[3] = params.species[1].mate_hue;
  out[4] = params.food_offset; out[5] = f32(params.species[1].base); out[6] = f32(params.species[2].cap);
  out[7] = params.species[2].diet_hue; out[8] = params.species[1].turn_sign; out[9] = f32(params.budget);
  out[10] = params.species[0].mate_size; out[11] = params.plant_scatter; out[12] = params.species[2].hue_mut;
  out[13] = params.species[2].range; out[14] = params.species[1].range;
}` });
	const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
	const uniform = device.createBuffer({ size: PARAMS.size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const out = device.createBuffer({ size: 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
	const data = new DataView(new ArrayBuffer(PARAMS.size));
	PARAMS.pack(p, data);
	device.queue.writeBuffer(uniform, 0, data.buffer);
	const encoder = device.createCommandEncoder();
	const pass = encoder.beginComputePass();
	pass.setPipeline(pipeline);
	pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: { buffer: out } }] }));
	pass.dispatchWorkgroups(1);
	pass.end();
	device.queue.submit([encoder.finish()]);
	const got = Array.from(new Float32Array(await readBuffer(device, out)).slice(0, 15));
	assertEquals(got, [370, 6, 37, 6.5, 99, 11, 5, 2.5, 1, 23, 0.5, 0.25, 3.5, 19, 17]);
});
