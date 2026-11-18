# Ecosystem on WebGPU Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `ecosystem/ecosystem.html`'s Canvas2D simulation with a WebGPU one: every organism a GPU agent with local rules, an HDR trail buffer, and a generated settings panel covering eight new looks plus reset.

**Architecture:** One self-contained HTML page. Its `<script type="module" id="core">` holds six sections in order: layout, settings, shaders, simulation, rendering and app. Each frame, compute passes build a spatial grid (count, prefix-sum, scatter), step plants, animals and predators, and commit births and deaths through atomic claims and free-slot stacks. Render passes then fade an `rgba16float` trail texture, draw instanced round-capped strokes and marks into it, and tone-map it to the canvas.

**Tech Stack:** WebGPU and WGSL, plain ES modules, no dependencies. The tests run in Deno 2.9.7, which runs WebGPU headless on this Mac, with `jsr:@std/assert@1`. The smoke test drives headless Google Chrome over the DevTools protocol.

**Spec:** `ecosystem/docs/2026-10-12-webgpu-ecosystem-design.md`. Read its Status amendments first.

**Executed 2026-10-12.** The review sequence changed the code after these tasks ran, and `ecosystem.html` and `tests/` are now the reference. This plan records the build order.

**Provenance:** every code block below was built and run in a scratch copy on 2026-10-12. All 23 Deno tests passed, and so did `tests/smoke.js` in headless Chrome. Paste the code exactly; a deviation needs a failing test that justifies it.

## Global Constraints

- **One page.** It stays a single HTML file. The shaders are inline template strings, and the page opens from `file://`.
- **No dependencies, no build step.** The page loads nothing external.
- **Browser floor:** WebGPU in Firefox 147+ on Apple Silicon, Chrome or Edge 113+, or Safari 26+. Without it, the page shows an overlay. No fallback renderer.
- **The tests import the page.** `tests/harness.js` extracts the first `<script type="module" id="core">…</script>` from `ecosystem.html`, so core code must never contain the literal `</script>`.
- **The page starts only in a browser.** `start()` runs only when `globalThis.document` exists, so the tests can import the module.
- **Storage buffers:** at most 8 per shader stage. All species share the `orgs`, `locks`, `free`, `births` and `deaths` buffers, in regions, to stay under it.
- **Reserved words:** WGSL reserves `target`, which is why the prey fields are `prey` and `prey_gen`.
- **Uniform layout:** struct layouts come from one field table each (`layout()`), so WGSL and JavaScript never spell an offset twice. A nested uniform array is emitted with `@align(16)`.
- **Atomics:** live only in `locks` and `counters`. `claim()` uses `atomicExchange`, and `try_mate()` uses `atomicMax` against `frame + 1`.
- **Code style:** tab indentation. Comments say what the code is, one line, never history.
- **Run the tests from `ecosystem/`:** `deno test --allow-read tests/`, then `deno lint tests/` for lint.
- **No git.** The directory is not a repository, so there are no commit steps. Never delete the original page: Task 1 moves it to `docs/`.

## Review Focus

These five inputs are the most likely to hurt a real user. Each is pinned by a test in the task that owns the code:

1. **Capacities so small that the seed holds no predators.** Every run would restart at once, forever. The seed starts at least two of each species (Task 2, `seed:` test).
2. **A blank, fractional or out-of-range value typed into the panel.** A radius below 8 px would overrun the grid buffer. Values clamp to their range, a blank keeps the previous value, and capacities floor to whole numbers (Task 1, `normalize:` test).
3. **A restart while a population read is in flight.** A stale "0 predators" would restart the new run. The census ignores reads from an earlier run (Task 4, `census:` test).
4. **An organism dying of age in the frame it is eaten.** Two death records would push its slot twice and hand it to two newborns. Every death claims the slot first (Task 2, `meal: a plant dying of age` test).
5. **A window that shrinks, leaving organisms outside the world.** The grid clamps their cell instead of writing out of bounds (Task 2, the first `grid:` test seeds one organism outside the world).

---
### Task 1: Page skeleton, test harness, struct layouts and settings

**Files:**
- Move: `ecosystem/ecosystem.html` → `ecosystem/docs/ecosystem-canvas2d.html` (the original, which the spec's line references cite)
- Create: `ecosystem/ecosystem.html`
- Create: `ecosystem/tests/harness.js`
- Test: `ecosystem/tests/settings.test.js`

**Interfaces:**
- Produces: `layout(name, fields) → { name, size, wgsl, pack(values, view, base), unpack(view, base), members }`
- Produces: the layouts `SPECIES`, `PARAMS`, `ORG`, `DEATH` and `RENDER`
- Produces: `SETTINGS` (rows of `{ id, group, label, def, apply: 'live'|'restart'|'resize', min?, max?, step?, options? }`), `defaults()`, `normalize(setting, raw, previous)`, `changeEffect(before, after) → 'none'|'live'|'resize'|'restart'`
- Produces, in the harness: `loadCore()`, `gpu()`, `readBuffer(device, buffer, size?)`, `simWith(core, device, overrides, population, world?)`, `run(device, sim, passes, frames?)`, `readOrgs(core, device, sim)`, `readU32(device, buffer)`

- [ ] **Step 1: Keep the original**

```bash
cd ~/Documents/Projects/docker-images/ecosystem && mv ecosystem.html docs/ecosystem-canvas2d.html
```

- [ ] **Step 2: Write the harness**

`tests/harness.js`:

```js
// Loads the page's core module and a GPU device for the tests.

const PAGE = new URL('../ecosystem.html', import.meta.url);

export async function loadCore() {
	const html = await Deno.readTextFile(PAGE);
	const match = html.match(/<script type="module" id="core">([\s\S]*?)<\/script>/);
	if (!match) throw new Error('ecosystem.html has no <script type="module" id="core">');
	return import('data:text/javascript,' + encodeURIComponent(match[1]));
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

export async function readBuffer(device, buffer, size = buffer.size) {
	const staging = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	const encoder = device.createCommandEncoder();
	encoder.copyBufferToBuffer(buffer, 0, staging, 0, size);
	device.queue.submit([encoder.finish()]);
	await staging.mapAsync(GPUMapMode.READ);
	const copy = staging.getMappedRange().slice(0);
	staging.destroy();
	return copy;
}

/** A Sim on a small world with test settings; `population` is one array of partial orgs per species. */
export async function simWith(core, device, overrides, population, world = [370, 222]) {
	const sim = new core.Sim(device);
	await sim.check();
	sim.seed = 777;
	sim.restart({ ...core.defaults(), ...overrides }, world, population);
	return sim;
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
```
- [ ] **Step 3: Write the failing settings tests**

`tests/settings.test.js`:

```js
import { assertEquals } from 'jsr:@std/assert@1';
import { loadCore } from './harness.js';

const core = await loadCore();
const setting = (id) => core.SETTINGS.find((s) => s.id === id);

Deno.test('normalize: out-of-range numbers clamp, blanks keep the previous value, capacities are whole', () => {
	assertEquals(core.normalize(setting('radius'), '3', 41), 8);
	assertEquals(core.normalize(setting('radius'), '', 41), 41);
	assertEquals(core.normalize(setting('foodHueOffset'), '400', 97), 180);
	assertEquals(core.normalize(setting('animalCap'), '1234.9', 7), 1234);
	assertEquals(core.normalize(setting('stroke'), 'sparkles', 'dots'), 'dots');
	assertEquals(core.normalize(setting('markBirths'), true, false), true);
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
	assertEquals(core.defaults().radius, 64);
	assertEquals(core.changeEffect(changed, core.defaults()), 'restart');
});

Deno.test('apply stage: each change reports the effect its table row declares', () => {
	const d = core.defaults();
	assertEquals(core.changeEffect(d, { ...d, predatorCap: 77 }), 'restart');
	assertEquals(core.changeEffect(d, { ...d, resolution: 0.5 }), 'resize');
	assertEquals(core.changeEffect(d, { ...d, radius: 37 }), 'live');
	assertEquals(core.changeEffect(d, { ...d, radius: 37, resolution: 0.5 }), 'resize');
	assertEquals(core.changeEffect(d, { ...d }), 'none');
});
```
- [ ] **Step 4: Run them to see them fail**

Run: `cd ~/Documents/Projects/docker-images/ecosystem && deno test --allow-read tests/settings.test.js`
Expected: FAIL. There is no `ecosystem.html` yet, so `loadCore` throws `NotFound`.

- [ ] **Step 5: Write the page with the layout and settings sections**

`ecosystem.html`:

```html
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Ecosystem Simulation</title>
<style>
	html, body { margin: 0; height: 100%; background: black; overflow: hidden; }
	canvas { display: block; width: 100vw; height: 100vh; }
	#panel { display: none; position: fixed; top: 0; left: 0; max-height: 100vh; overflow-y: auto; box-sizing: border-box;
		padding: 10px; background: rgba(0, 0, 0, 0.8); color: white; font: 13px system-ui, sans-serif; }
	#panel.open { display: block; }
	#panel fieldset { border: 1px solid #444; margin: 0 0 8px; }
	#panel label { display: flex; justify-content: space-between; gap: 12px; margin: 3px 0; }
	#panel input[type=number], #panel select { width: 90px; }
	#panel .buttons { display: flex; gap: 8px; }
	#readout { white-space: pre; color: gray; font: 16px system-ui, sans-serif; margin: 0 0 10px; }
	#overlay { position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
		gap: 12px; background: black; color: white; font: 15px system-ui, sans-serif; padding: 24px; }
	#overlay[hidden] { display: none; }
	#overlay pre { white-space: pre-wrap; max-width: 80ch; }
</style>
</head>
<body>
<canvas id="ecosystem"></canvas>
<div id="panel">
	<div id="readout"></div>
	<div class="buttons"><button id="reset" type="button">Reset to defaults</button><button id="restart" type="button">Restart run</button></div>
	<form id="settings"></form>
</div>
<div id="overlay" hidden><pre></pre><button type="button" hidden onclick="location.reload()">Reload</button></div>
<script type="module" id="core">
// ---------------------------------------------------------------- layout

const SCALARS = {
	f32: { align: 4, size: 4 },
	u32: { align: 4, size: 4 },
	vec2f: { align: 8, size: 8 },
	vec2u: { align: 8, size: 8 },
};

const roundUp = (n, k) => Math.ceil(n / k) * k;

/**
 * A WGSL struct and its byte packing, from one field table.
 * A field is [name, scalar type] or [name, nested layout, count].
 */
export function layout(name, fields) {
	let offset = 0;
	let align = 4;
	const members = fields.map(([key, type, count]) => {
		const nested = typeof type !== 'string';
		const a = nested ? 16 : SCALARS[type].align;
		const stride = nested ? roundUp(type.size, 16) : SCALARS[type].size;
		offset = roundUp(offset, a);
		const member = { key, type, count, offset, stride, nested };
		offset += nested ? stride * count : stride;
		align = Math.max(align, a);
		return member;
	});
	const size = roundUp(offset, align);
	const wgsl = `struct ${name} {\n${members
		.map((m) => `  ${m.nested ? `@align(16) ${m.key}: array<${m.type.name}, ${m.count}>` : `${m.key}: ${m.type}`},`)
		.join('\n')}\n}\n`;

	function pack(values, view, base = 0) {
		for (const m of members) {
			const at = base + m.offset;
			const v = values[m.key];
			if (v === undefined) throw new Error(`${name}.${m.key} has no value`);
			if (m.nested) v.forEach((item, i) => m.type.pack(item, view, at + i * m.stride));
			else if (m.type === 'f32') view.setFloat32(at, v, true);
			else if (m.type === 'u32') view.setUint32(at, v, true);
			else if (m.type === 'vec2f') { view.setFloat32(at, v[0], true); view.setFloat32(at + 4, v[1], true); }
			else { view.setUint32(at, v[0], true); view.setUint32(at + 4, v[1], true); }
		}
	}

	function unpack(view, base = 0) {
		const out = {};
		for (const m of members) {
			const at = base + m.offset;
			if (m.nested) out[m.key] = Array.from({ length: m.count }, (_, i) => m.type.unpack(view, at + i * m.stride));
			else if (m.type === 'f32') out[m.key] = view.getFloat32(at, true);
			else if (m.type === 'u32') out[m.key] = view.getUint32(at, true);
			else if (m.type === 'vec2f') out[m.key] = [view.getFloat32(at, true), view.getFloat32(at + 4, true)];
			else out[m.key] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
		}
		return out;
	}

	return { name, size, wgsl, pack, unpack, members };
}

export const SPECIES = layout('Species', [
	['base', 'u32'], ['cap', 'u32'], ['food', 'u32'], ['turn_sign', 'f32'],
	['max_age', 'f32'], ['age_jitter', 'f32'], ['move_energy', 'f32'], ['start_energy', 'f32'],
	['bite', 'f32'], ['max_energy', 'f32'], ['repro', 'f32'], ['speed', 'f32'],
	['diet_size', 'f32'], ['diet_hue', 'f32'], ['mate_age', 'f32'], ['pad', 'f32'],
]);

export const PARAMS = layout('Params', [
	['world', 'vec2f'], ['frame', 'u32'], ['seed', 'u32'],
	['grid', 'vec2u'], ['cells', 'u32'], ['total', 'u32'],
	['radius', 'f32'], ['turn', 'f32'], ['screen_factor', 'f32'], ['size_mut', 'f32'],
	['start_size', 'f32'], ['min_size', 'f32'], ['max_size', 'f32'], ['hue_mut', 'f32'],
	['mate_hue', 'f32'], ['food_offset', 'f32'], ['budget', 'u32'],
	['species', SPECIES, 3],
]);

export const ORG = layout('Org', [
	['pos', 'vec2f'], ['prev', 'vec2f'],
	['dir', 'f32'], ['speed', 'f32'], ['energy', 'f32'], ['age', 'f32'],
	['max_age', 'f32'], ['size', 'f32'], ['max_size', 'f32'], ['hue', 'f32'],
	['prey', 'u32'], ['prey_gen', 'u32'], ['gen', 'u32'], ['alive', 'u32'],
]);

export const DEATH = layout('Death', [
	['pos', 'vec2f'], ['slot', 'u32'], ['kind', 'u32'], ['hue', 'f32'], ['size', 'f32'],
]);

export const RENDER = layout('Render', [
	['scale', 'f32'], ['fade', 'f32'], ['speed_width', 'f32'], ['exposure', 'f32'],
	['stroke', 'u32'], ['colour', 'u32'], ['show_plants', 'u32'], ['marks', 'u32'],
]);

// ---------------------------------------------------------------- settings

/**
 * Every setting, in panel order. `apply` says what a change does:
 * live (next frame), restart (a new run) or resize (new render buffers).
 */
export const SETTINGS = [
	{ id: 'plantCap', group: 'Populations', label: 'Plant capacity', def: 3000, apply: 'restart', min: 4 },
	{ id: 'animalCap', group: 'Populations', label: 'Animal capacity', def: 1500, apply: 'restart', min: 2 },
	{ id: 'predatorCap', group: 'Populations', label: 'Predator capacity', def: 500, apply: 'restart', min: 2 },
	{ id: 'radius', group: 'Behaviour', label: 'Sensing radius (px)', def: 64, apply: 'live', min: 8 },
	{ id: 'searchBudget', group: 'Behaviour', label: 'Search budget (candidates)', def: 64, apply: 'live', min: 1 },
	{ id: 'turn', group: 'Behaviour', label: 'Max turn rate (rad/frame, 0 snaps)', def: 0, apply: 'live', min: 0, step: 0.01 },
	{ id: 'plantMaxAge', group: 'Plants', label: 'Max age', def: 500, apply: 'live', min: 1 },
	{ id: 'animalMaxAge', group: 'Animals', label: 'Max age', def: 1500, apply: 'live', min: 1 },
	{ id: 'animalMoveEnergy', group: 'Animals', label: 'Move energy', def: 0.1, apply: 'live', min: 0, step: 0.01 },
	{ id: 'animalStartEnergy', group: 'Animals', label: 'Starting energy', def: 75, apply: 'live', min: 1 },
	{ id: 'animalBite', group: 'Animals', label: 'Bite', def: 100, apply: 'live', min: 1 },
	{ id: 'animalMaxEnergy', group: 'Animals', label: 'Max energy', def: 250, apply: 'live', min: 1 },
	{ id: 'animalRepro', group: 'Animals', label: 'Reproduction threshold', def: 100, apply: 'live', min: 1 },
	{ id: 'animalSpeed', group: 'Animals', label: 'Speed', def: 1, apply: 'live', min: 0, step: 0.1 },
	{ id: 'animalDietSize', group: 'Animals', label: 'Diet size tolerance', def: 0.25, apply: 'live', min: 0, step: 0.01 },
	{ id: 'animalDietHue', group: 'Animals', label: 'Diet hue width (°)', def: 18, apply: 'live', min: 0 },
	{ id: 'predatorMaxAge', group: 'Predators', label: 'Max age', def: 2000, apply: 'live', min: 1 },
	{ id: 'predatorMoveEnergy', group: 'Predators', label: 'Move energy', def: 0.1, apply: 'live', min: 0, step: 0.01 },
	{ id: 'predatorStartEnergy', group: 'Predators', label: 'Starting energy', def: 150, apply: 'live', min: 1 },
	{ id: 'predatorBite', group: 'Predators', label: 'Bite', def: 200, apply: 'live', min: 1 },
	{ id: 'predatorMaxEnergy', group: 'Predators', label: 'Max energy', def: 500, apply: 'live', min: 1 },
	{ id: 'predatorRepro', group: 'Predators', label: 'Reproduction threshold', def: 200, apply: 'live', min: 1 },
	{ id: 'predatorSpeed', group: 'Predators', label: 'Speed', def: 1.5, apply: 'live', min: 0, step: 0.1 },
	{ id: 'predatorDietSize', group: 'Predators', label: 'Diet size tolerance', def: 0.17, apply: 'live', min: 0, step: 0.01 },
	{ id: 'predatorDietHue', group: 'Predators', label: 'Diet hue width (°)', def: 2, apply: 'live', min: 0 },
	{ id: 'startSize', group: 'Evolution', label: 'Start size', def: 5, apply: 'live', min: 0.1, step: 0.1 },
	{ id: 'minSize', group: 'Evolution', label: 'Min size', def: 1, apply: 'live', min: 0.1, step: 0.1 },
	{ id: 'maxSize', group: 'Evolution', label: 'Max size', def: 20, apply: 'live', min: 0.1, step: 0.1 },
	{ id: 'sizeMutation', group: 'Evolution', label: 'Size mutation', def: 0.5, apply: 'live', min: 0, step: 0.1 },
	{ id: 'hueMutation', group: 'Evolution', label: 'Hue mutation (°)', def: 18, apply: 'live', min: 0 },
	{ id: 'mateHue', group: 'Evolution', label: 'Mate hue tolerance (°)', def: 4, apply: 'live', min: 0 },
	{ id: 'foodHueOffset', group: 'Evolution', label: 'Food hue offset (°)', def: 120, apply: 'live', min: 0, max: 180 },
	{ id: 'resolution', group: 'Rendering', label: 'Resolution', def: 1, apply: 'resize', min: 0.25, max: 1, step: 0.25 },
	{ id: 'fade', group: 'Rendering', label: 'Fade', def: 0.02, apply: 'live', min: 0, max: 1, step: 0.005 },
	{ id: 'stroke', group: 'Rendering', label: 'Stroke', def: 'segments', apply: 'live', options: ['dots', 'segments'] },
	{ id: 'speedWidth', group: 'Rendering', label: 'Speed → width', def: 0, apply: 'live', min: 0, step: 0.1 },
	{ id: 'blend', group: 'Rendering', label: 'Blend', def: 'additive', apply: 'live', options: ['normal', 'additive'] },
	{ id: 'colour', group: 'Rendering', label: 'Colour', def: 'hunger', apply: 'live', options: ['hunger', 'solid'] },
	{ id: 'exposure', group: 'Rendering', label: 'Exposure', def: 1, apply: 'live', min: 0, step: 0.1 },
	{ id: 'showPlants', group: 'Rendering', label: 'Show plants', def: false, apply: 'live' },
	{ id: 'markKills', group: 'Rendering', label: 'Mark kills', def: false, apply: 'live' },
	{ id: 'markStarvation', group: 'Rendering', label: 'Mark starvation', def: false, apply: 'live' },
	{ id: 'markBirths', group: 'Rendering', label: 'Mark births', def: false, apply: 'live' },
];

export function defaults() {
	return Object.fromEntries(SETTINGS.map((s) => [s.id, s.def]));
}

/** A raw form value made valid for `setting`; a blank or unparsable number keeps `previous`. */
export function normalize(setting, raw, previous) {
	if (typeof setting.def === 'boolean') return Boolean(raw);
	if (setting.options) return setting.options.includes(raw) ? raw : previous;
	let n = Number.parseFloat(raw);
	if (!Number.isFinite(n)) return previous;
	if (setting.apply === 'restart') n = Math.floor(n);
	if (setting.min !== undefined) n = Math.max(setting.min, n);
	if (setting.max !== undefined) n = Math.min(setting.max, n);
	return n;
}

/** The strongest effect among the settings that differ: restart > resize > live > none. */
export function changeEffect(before, after) {
	const rank = { live: 1, resize: 2, restart: 3 };
	let worst = 0;
	for (const s of SETTINGS) {
		if (before[s.id] !== after[s.id]) worst = Math.max(worst, rank[s.apply]);
	}
	return ['none', 'live', 'resize', 'restart'][worst];
}
</script>
</body>
</html>
```
- [ ] **Step 6: Run the tests to see them pass**

Run: `deno test --allow-read tests/settings.test.js`
Expected: PASS, 3 tests.

---

### Task 2: Simulation shaders and `Sim`

**Files:**
- Modify: `ecosystem/ecosystem.html`, appending the `shaders` and `simulation` sections to the core script
- Test: `ecosystem/tests/sim.test.js`, `ecosystem/tests/grid.test.js`, `ecosystem/tests/life.test.js`

**Interfaces:**
- Consumes: `layout`, `SPECIES`, `PARAMS`, `ORG`, `DEATH`, `defaults()` (Task 1)
- Produces: the constants `FREE=0`, `BIRTHS=3`, `DEATHS=6`, `COUNTERS=9`, `NONE=0xffffffff`, `DIED={age,starved,eaten}`, and `PASSES=['grid','plants','animals','predators','commit']`
- Produces: `shaderErrors(modules)`, `screenFactor(world)`, `paramsFor(values, world, frame, seed)`, `seedPopulation(values, world, random?)`
- Produces: `class Sim`, with `constructor(device)`, `check()`, `restart(values, world, population?)`, `resize(world)` and `step(encoder, passes?)`. Its fields: `uniform`, `counters`, `orgs`, `locks`, `free`, `births`, `deaths`, `cellCount`, `cellStart`, `sorted`, `params`, `frame`, `total`, `values` and `world`.
- The binding numbers every shader uses: 0 params, 1 orgs, 2 locks, 3 counters, 4 cell_count, 5 cell_start, 6 rank, 7 sorted, 8 blocks, 9 free, 10 births, 11 deaths. The renderer adds 12 for the look uniform and 13 for the trail texture.

- [ ] **Step 1: Write the failing tests**

`tests/sim.test.js`:

```js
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
	const v = { ...defaults(), radius: 37, plantCap: 11, animalCap: 7, predatorCap: 5, mateHue: 6.5, foodHueOffset: 99, searchBudget: 23 };
	const p = paramsFor(v, [370, 222], 41, 12345);
	const module = device.createShaderModule({ code: core.SPECIES.wgsl + PARAMS.wgsl + `
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> out: array<f32>;
@compute @workgroup_size(1) fn main() {
  out[0] = params.world.x; out[1] = f32(params.grid.y); out[2] = params.radius; out[3] = params.mate_hue;
  out[4] = params.food_offset; out[5] = f32(params.species[1].base); out[6] = f32(params.species[2].cap);
  out[7] = params.species[2].diet_hue; out[8] = params.species[1].turn_sign; out[9] = f32(params.budget);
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
	const got = Array.from(new Float32Array(await readBuffer(device, out)).slice(0, 10));
	assertEquals(got, [370, 6, 37, 6.5, 99, 11, 5, 2, 1, 23]);
});
```
`tests/grid.test.js`:

```js
import { assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readU32, run, simWith } from './harness.js';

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
	// One organism outside the world, as after the window shrinks.
	population[1][0].pos = [world[0] + 50, world[1] + 9];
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
	const base = [0, caps[0], caps[0] + caps[1]];
	population.forEach((list, s) => list.forEach((o, k) => {
		const cx = Math.min(Math.floor(o.pos[0] / cellW), p.grid[0] - 1);
		const cy = Math.min(Math.floor(o.pos[1] / cellH), p.grid[1] - 1);
		const c = s * p.cells + cy * p.grid[0] + cx;
		expected.set(base[s] + k, c);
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
```
`tests/life.test.js`:

```js
import { assert, assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, readOrgs, readU32, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();
const { NONE, FREE, BIRTHS, DEATHS } = core;

// Test values differ from every default.
const SETTINGS = {
	plantCap: 40, animalCap: 30, predatorCap: 6, radius: 37, foodHueOffset: 110,
	animalDietHue: 9, animalDietSize: 0.3, animalBite: 90, animalMaxEnergy: 260, animalRepro: 80,
	animalMoveEnergy: 0.2, mateHue: 6, sizeMutation: 0.7,
};
const plant = (pos, extra = {}) => ({ pos, prev: pos, size: 4, max_size: 4, hue: 10, max_age: 1e6, ...extra });
// Hungry (deficit 160 ≥ bite 90), about to retarget (age 19 → 20), not moving, eats plants of hue 10.
const animal = (pos, extra = {}) => ({
	pos, prev: pos, size: 4, max_size: 4, hue: 120, energy: 100, max_age: 1e6, age: 19, speed: 0, dir: 0, prey: NONE, ...extra,
});

Deno.test('meal: 1,000 hungry animals on one plant produce one winner and one death', async () => {
	const animals = Array.from({ length: 1000 }, (_, k) => animal([100 + (k % 10) * 0.05, 100 + Math.floor(k / 100) * 0.05]));
	const sim = await simWith(core, device, { ...SETTINGS, animalCap: 1000 }, [[plant([100.2, 100.2])], animals, []]);
	await run(device, sim, ['grid', 'animals']);
	const counters = await readU32(device, sim.counters);
	assertEquals(counters[DEATHS + 0], 1);
	const orgs = await readOrgs(core, device, sim);
	const fed = orgs.slice(40, 1040).filter((o) => o.energy > 150);
	assertEquals(fed.length, 1);
	assertAlmostEquals(fed[0].energy, 100 - 0.2 + 90, 1e-3);
});

Deno.test('meal: a plant dying of age is never also eaten', async () => {
	const sim = await simWith(core, device, SETTINGS, [[plant([100, 100], { age: 9, max_age: 10 })], [animal([100.3, 100])], []]);
	await run(device, sim, ['grid', 'plants', 'animals']);
	const counters = await readU32(device, sim.counters);
	assertEquals(counters[DEATHS + 0], 1);
	const orgs = await readOrgs(core, device, sim);
	assertAlmostEquals(orgs[40].energy, 100 - 0.2, 1e-3);
});

Deno.test('target: a prey slot reused by a newborn is dropped', async () => {
	// Slot 0 holds generation 3; the first animal remembers generation 2, the second generation 3.
	const prey = plant([300, 50], { gen: 3 });
	const stale = animal([200, 50], { age: 4, prey: 0, prey_gen: 2 });
	const fresh = animal([200, 150], { age: 4, prey: 0, prey_gen: 3 });
	const sim = await simWith(core, device, SETTINGS, [[prey], [stale, fresh], []]);
	await run(device, sim, ['grid', 'animals']);
	const orgs = await readOrgs(core, device, sim);
	assertEquals(orgs[40].prey, NONE);
	assertEquals(orgs[41].prey, 0);
});

Deno.test('radius: food just outside is invisible, food just inside is found', async () => {
	const out = animal([50, 50]);
	const inn = animal([250, 50]);
	const plants = [plant([50 + 38, 50]), plant([250 + 36, 50])];
	const sim = await simWith(core, device, SETTINGS, [plants, [out, inn], []]);
	await run(device, sim, ['grid', 'animals']);
	const orgs = await readOrgs(core, device, sim);
	assertEquals(orgs[40].prey, NONE);
	assertEquals(orgs[41].prey, 1);
});

Deno.test('diet: wrong hue or wrong size is not food', async () => {
	const plants = [plant([60, 60], { hue: 10 + 30 }), plant([260, 60], { max_size: 4.5 })];
	const sim = await simWith(core, device, SETTINGS, [plants, [animal([50, 60]), animal([250, 60])], []]);
	await run(device, sim, ['grid', 'animals']);
	const orgs = await readOrgs(core, device, sim);
	assertEquals(orgs[40].prey, NONE);
	assertEquals(orgs[41].prey, NONE);
});

Deno.test('turn: heading changes by at most the turn rate', async () => {
	const sim = await simWith(core, device, { ...SETTINGS, turn: 0.05 }, [[plant([100, 130])], [animal([100, 100])], []]);
	await run(device, sim, ['grid', 'animals']);
	const orgs = await readOrgs(core, device, sim);
	assertAlmostEquals(orgs[40].dir, 0.05, 1e-5);
});

Deno.test('wrap: steering and movement take the short way across the edges', async () => {
	const world = [370, 222];
	const sim = await simWith(core, device, SETTINGS, [
		[plant([world[0] - 2, 100])],
		[animal([2, 100], { speed: 1, energy: 10 })],
		[],
	], world);
	await run(device, sim, ['grid', 'animals']);
	const [a] = (await readOrgs(core, device, sim)).slice(40);
	assertAlmostEquals(Math.abs(a.dir), Math.PI, 1e-4);
	assertAlmostEquals(a.pos[0], 1, 1e-4);
	await run(device, sim, ['grid', 'animals'], 2);
	const [b] = (await readOrgs(core, device, sim)).slice(40);
	assertAlmostEquals(b.pos[0], world[0] - 1, 1e-3);
});

Deno.test('mate: each animal mates at most once a frame, under contention', async () => {
	// 24 animals, each beside its own plant, all able to mate; the plants sit within 1 px.
	const animals = [];
	const plants = [];
	for (let k = 0; k < 24; k++) {
		const x = 100 + (k % 6) * 3;
		const y = 100 + Math.floor(k / 6) * 3;
		animals.push(animal([x, y], { energy: 170, age: 39, max_age: 300 }));
		plants.push(plant([x + 0.4, y]));
	}
	const sim = await simWith(core, device, { ...SETTINGS, animalCap: 60 }, [plants, animals, []]);
	await run(device, sim, ['grid', 'animals']);
	const counters = await readU32(device, sim.counters);
	const locks = await readU32(device, sim.locks);
	const orgs = await readOrgs(core, device, sim);
	const initiators = [];
	const partners = [];
	for (let i = 40; i < 64; i++) {
		const paid = Math.abs(orgs[i].energy - (170 - 0.2 + 90 - 80)) < 1e-3;
		if (paid) initiators.push(i);
		if (locks[i * 3 + 2] === 1) partners.push(i);
	}
	assert(initiators.length > 0, 'nobody mated');
	assertEquals(counters[BIRTHS + 1], 2 * initiators.length);
	assertEquals(partners.length, initiators.length);
	assertEquals(initiators.filter((i) => partners.includes(i)), []);
});

Deno.test('commit: births beyond the free slots are dropped and no slot is handed out twice', async () => {
	// Capacity 8: four mature plants that can pair, two dying far away, two free slots.
	const maters = [plant([100, 100]), plant([101, 100]), plant([100, 101]), plant([101, 101])];
	const dying = [plant([300, 200], { age: 9, max_age: 10 }), plant([10, 200], { age: 9, max_age: 10 })];
	const sim = await simWith(core, device, { ...SETTINGS, plantCap: 8 }, [[...maters, ...dying], [], []]);
	await run(device, sim, ['grid', 'plants', 'commit']);
	const counters = await readU32(device, sim.counters);
	assert(counters[BIRTHS + 0] >= 4, `births ${counters[BIRTHS + 0]}`);
	const orgs = (await readOrgs(core, device, sim)).slice(0, 8);
	assertEquals(orgs.filter((o) => o.alive).length, 8);
	assertEquals(counters[FREE + 0], 0);
	assertEquals(orgs.filter((o) => o.alive && o.age === 0).length, 4);
	assertEquals(orgs[4].gen, 1);
	assertEquals(orgs[5].gen, 1);
});

Deno.test('commit: alive equals capacity minus free after a long run', async () => {
	const values = { ...core.defaults(), plantCap: 400, animalCap: 200, predatorCap: 60, radius: 30 };
	const world = [370, 222];
	const sim = await simWith(core, device, values, core.seedPopulation(values, world, Math.random), world);
	await run(device, sim, core.PASSES, 300);
	const counters = await readU32(device, sim.counters);
	const orgs = await readOrgs(core, device, sim);
	const free = await readU32(device, sim.free);
	const caps = [400, 200, 60];
	const base = [0, 400, 600];
	for (let s = 0; s < 3; s++) {
		const alive = orgs.slice(base[s], base[s] + caps[s]).filter((o) => o.alive).length;
		assertEquals(alive, caps[s] - counters[FREE + s], `species ${s}`);
		const slots = Array.from(free.slice(base[s], base[s] + counters[FREE + s]));
		assertEquals(new Set(slots).size, slots.length, `species ${s}: duplicate free slot`);
		for (const slot of slots) assertEquals(orgs[slot].alive, 0, `free slot ${slot} is alive`);
	}
});

Deno.test('budget: a search examines at most the budget, the home cell first', async () => {
	// The animal's home cell holds `crowd` inedible plants; edible food waits one cell east, 30 px away.
	const found = async (crowd, searchBudget) => {
		const plants = Array.from({ length: crowd }, (_, k) => plant([100 + (k % 20) * 0.5, 100 + Math.floor(k / 20) * 0.5], { hue: 300 }));
		plants.push(plant([135, 100]));
		const sim = await simWith(core, device, { ...SETTINGS, plantCap: 300, searchBudget }, [plants, [animal([105, 100])], []]);
		await run(device, sim, ['grid', 'animals']);
		return (await readOrgs(core, device, sim))[300].prey === crowd;
	};
	assertEquals(await found(30, 41), true);
	assertEquals(await found(50, 41), false);
	assertEquals(await found(200, 260), true);
});

Deno.test('seed: tiny capacities still start two of every species', () => {
	const v = { ...core.defaults(), plantCap: 4, animalCap: 2, predatorCap: 2 };
	assertEquals(core.seedPopulation(v, [300, 200]).map((list) => list.length), [2, 2, 2]);
});
```
- [ ] **Step 2: Run them to see them fail**

Run: `deno test --allow-read tests/sim.test.js tests/grid.test.js tests/life.test.js`
Expected: FAIL with `TypeError: core.Sim is not a constructor` (or `core.paramsFor is not a function`).

- [ ] **Step 3: Append the shaders section**

Append this section to the end of the `<script type="module" id="core">` block, immediately before its closing `</script>`:

```js
// ---------------------------------------------------------------- shaders

/** Counter slots: free-stack tops, then birth counts, then death counts, one per species. */
export const FREE = 0;
export const BIRTHS = 3;
export const DEATHS = 6;
export const COUNTERS = 9;
export const NONE = 0xffffffff;
export const DIED = { age: 0, starved: 1, eaten: 2 };

const COMMON = `
${SPECIES.wgsl}${PARAMS.wgsl}${ORG.wgsl}${DEATH.wgsl}
const FREE = ${FREE}u;
const BIRTHS = ${BIRTHS}u;
const DEATHS = ${DEATHS}u;
const NONE = ${NONE}u;
const DIED_AGE = ${DIED.age}u;
const DIED_STARVED = ${DIED.starved}u;
const DIED_EATEN = ${DIED.eaten}u;
const CLAIMED = 0u;
const MATED = 1u;
const OWED = 2u;

@group(0) @binding(0) var<uniform> params: Params;

fn species_of(i: u32) -> u32 {
  if (i >= params.species[2].base) { return 2u; }
  if (i >= params.species[1].base) { return 1u; }
  return 0u;
}

fn grid_cell(p: vec2f) -> vec2u {
  let c = vec2u(max(p, vec2f(0.0)) / (params.world / vec2f(params.grid)));
  return min(c, params.grid - 1u);
}

fn cell_index(s: u32, c: vec2u) -> u32 {
  return s * params.cells + c.y * params.grid.x + c.x;
}

fn wrap(p: vec2f) -> vec2f {
  return p - params.world * floor(p / params.world);
}

fn wrap_delta(d: vec2f) -> vec2f {
  return d - params.world * round(d / params.world);
}

fn hue_dist(a: f32, b: f32) -> f32 {
  let d = abs(a - b) % 360.0;
  return min(d, 360.0 - d);
}

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn rand(state: ptr<function, u32>) -> f32 {
  *state = pcg(*state);
  return f32(*state) / 4294967296.0;
}

fn seed_for(i: u32, salt: u32) -> u32 {
  return pcg(i ^ pcg(params.frame ^ pcg(params.seed ^ salt)));
}
`;

const GRID = COMMON + `
@group(0) @binding(1) var<storage, read> orgs: array<Org>;
@group(0) @binding(4) var<storage, read_write> cell_count: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> rank: array<u32>;

@compute @workgroup_size(64)
fn grid_count(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= params.total || orgs[g.x].alive == 0u) { return; }
  let c = cell_index(species_of(g.x), grid_cell(orgs[g.x].pos));
  rank[g.x] = atomicAdd(&cell_count[c], 1u);
}
`;

const SCAN = COMMON + `
@group(0) @binding(4) var<storage, read> cell_count: array<u32>;
@group(0) @binding(5) var<storage, read_write> cell_start: array<u32>;
@group(0) @binding(8) var<storage, read_write> blocks: array<u32>;

var<workgroup> tile: array<u32, 256>;

@compute @workgroup_size(256)
fn scan_blocks(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u) {
  let n = params.cells * 3u;
  let i = w.x * 256u + l;
  var v = 0u;
  if (i < n) { v = cell_count[i]; }
  tile[l] = v;
  workgroupBarrier();
  for (var off = 1u; off < 256u; off = off * 2u) {
    var add = 0u;
    if (l >= off) { add = tile[l - off]; }
    workgroupBarrier();
    tile[l] = tile[l] + add;
    workgroupBarrier();
  }
  if (i < n) { cell_start[i] = tile[l] - v; }
  if (l == 255u) { blocks[w.x] = tile[255]; }
}

@compute @workgroup_size(256)
fn scan_sums(@builtin(local_invocation_index) l: u32) {
  let nb = (params.cells * 3u + 255u) / 256u;
  let per = (nb + 255u) / 256u;
  var sum = 0u;
  for (var k = 0u; k < per; k++) {
    let j = l * per + k;
    if (j < nb) { sum += blocks[j]; }
  }
  tile[l] = sum;
  workgroupBarrier();
  for (var off = 1u; off < 256u; off = off * 2u) {
    var add = 0u;
    if (l >= off) { add = tile[l - off]; }
    workgroupBarrier();
    tile[l] = tile[l] + add;
    workgroupBarrier();
  }
  var running = tile[l] - sum;
  for (var k = 0u; k < per; k++) {
    let j = l * per + k;
    if (j < nb) {
      let b = blocks[j];
      blocks[j] = running;
      running += b;
    }
  }
}

@compute @workgroup_size(256)
fn scan_add(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u) {
  let n = params.cells * 3u;
  let i = w.x * 256u + l;
  if (i >= n) { return; }
  let start = cell_start[i] + blocks[w.x];
  cell_start[i] = start;
  if (i == n - 1u) { cell_start[n] = start + cell_count[i]; }
}
`;

const SCATTER = COMMON + `
@group(0) @binding(1) var<storage, read> orgs: array<Org>;
@group(0) @binding(5) var<storage, read> cell_start: array<u32>;
@group(0) @binding(6) var<storage, read> rank: array<u32>;
@group(0) @binding(7) var<storage, read_write> sorted: array<u32>;

@compute @workgroup_size(64)
fn grid_scatter(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= params.total || orgs[g.x].alive == 0u) { return; }
  let c = cell_index(species_of(g.x), grid_cell(orgs[g.x].pos));
  sorted[cell_start[c] + rank[g.x]] = g.x;
}
`;

/** Shared by the plant and consumer kernels: claims, events and the block search. */
const LIFE = COMMON + `
@group(0) @binding(1) var<storage, read_write> orgs: array<Org>;
@group(0) @binding(2) var<storage, read_write> locks: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> counters: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read> cell_start: array<u32>;
@group(0) @binding(7) var<storage, read> sorted: array<u32>;
@group(0) @binding(10) var<storage, read_write> births: array<Org>;
@group(0) @binding(11) var<storage, read_write> deaths: array<Death>;

// The first caller wins; an organism dies or is eaten at most once per frame.
fn claim(i: u32) -> bool {
  return atomicExchange(&locks[i * 3u + CLAIMED], 1u) == 0u;
}

fn claimed(i: u32) -> bool {
  return atomicLoad(&locks[i * 3u + CLAIMED]) != 0u;
}

// At most one mating per organism per frame.
fn try_mate(i: u32) -> bool {
  return atomicMax(&locks[i * 3u + MATED], params.frame + 1u) < params.frame + 1u;
}

// Claim the lower slot first, so two organisms that pick each other form one pair.
fn try_pair(i: u32, j: u32) -> bool {
  return try_mate(min(i, j)) && try_mate(max(i, j));
}

fn die(s: u32, i: u32, kind: u32) {
  let sp = params.species[s];
  let k = atomicAdd(&counters[DEATHS + s], 1u);
  if (k < sp.cap) {
    let o = orgs[i];
    deaths[sp.base + k] = Death(o.pos, i, kind, o.hue, o.size);
  }
}

fn spawn(s: u32, child: Org) {
  let sp = params.species[s];
  let k = atomicAdd(&counters[BIRTHS + s], 1u);
  if (k < sp.cap) { births[sp.base + k] = child; }
}

fn mutate_size(size: f32, m: f32, r: ptr<function, u32>) -> f32 {
  return clamp(size + rand(r) * m * 2.0 - m, params.min_size, params.max_size);
}

fn mutate_hue(hue: f32, m: f32, r: ptr<function, u32>) -> f32 {
  let h = (hue + rand(r) * m * 2.0 - m) % 360.0;
  return select(h, h + 360.0, h < 0.0);
}

const SEARCH_FOOD = 0u;
const SEARCH_MATE = 1u;

fn accepts(mode: u32, s: u32, i: u32, o: Org, j: u32) -> bool {
  let p = orgs[j];
  if (j == i || claimed(j)) { return false; }
  if (mode == SEARCH_FOOD) {
    let sp = params.species[s];
    let hd = hue_dist(o.hue, p.hue);
    return abs(o.size - p.max_size) < sp.diet_size
      && hd >= params.food_offset - sp.diet_hue && hd <= params.food_offset + sp.diet_hue;
  }
  if (s == 0u) {
    return p.size >= 0.75 * p.max_size
      && abs(p.max_size - o.max_size) <= params.size_mut
      && hue_dist(p.hue, o.hue) <= params.mate_hue;
  }
  return p.energy >= params.species[s].repro
    && abs(p.size - o.size) <= params.size_mut
    && hue_dist(p.hue, o.hue) <= params.mate_hue;
}

// Food: the nearest acceptable organism of the food species within the radius.
// Mate: the first acceptable organism of the same species within the radius.
fn search(mode: u32, s: u32, i: u32, o: Org) -> u32 {
  let t = select(s, params.species[s].food, mode == SEARCH_FOOD);
  let home = vec2i(grid_cell(o.pos));
  let g = vec2i(params.grid);
  var best = NONE;
  var best_d = params.radius;
  var budget = params.budget;
  for (var n = 0u; n < 9u; n++) {
    // The home cell first, so a spent budget has looked nearest.
    let off = vec2i(i32((n + 4u) % 9u % 3u) - 1, i32((n + 4u) % 9u / 3u) - 1);
    let c = vec2u((home + off + g) % g);
    let ci = cell_index(t, c);
    for (var k = cell_start[ci]; k < cell_start[ci + 1u]; k++) {
      if (budget == 0u) { return best; }
      budget -= 1u;
      let j = sorted[k];
        let d = length(wrap_delta(orgs[j].pos - o.pos));
      if (d <= best_d && accepts(mode, s, i, o, j)) {
        if (mode == SEARCH_MATE) { return j; }
        best = j;
        best_d = d;
      }
    }
  }
  return best;
}
`;

const PLANTS = LIFE + `
fn plant_child(o: Org, r: ptr<function, u32>) -> Org {
  var c: Org;
  if (rand(r) < 0.1) {
    c.pos = vec2f(rand(r), rand(r)) * params.world;
  } else {
    let d = max(o.size, params.screen_factor * 4.0);
    c.pos = wrap(o.pos + (vec2f(rand(r), rand(r)) * 20.0 - 10.0) * d);
  }
  let size = mutate_size(o.max_size, params.size_mut / 3.0, r);
  let sp = params.species[0];
  c.prev = c.pos;
  c.size = size / 2.0;
  c.max_size = size;
  c.hue = mutate_hue(o.hue, params.hue_mut / 5.0, r);
  c.max_age = sp.max_age + sp.age_jitter * rand(r);
  c.prey = NONE;
  return c;
}

@compute @workgroup_size(64)
fn plants(@builtin(global_invocation_id) g: vec3u) {
  let sp = params.species[0];
  if (g.x >= sp.cap) { return; }
  let i = sp.base + g.x;
  var o = orgs[i];
  if (o.alive == 0u) { return; }
  var r = seed_for(i, 1u);
  if (atomicExchange(&locks[i * 3u + OWED], 0u) == 1u) { o.size = o.size / 2.0; }
  o.age += 1.0;
  if (o.age >= o.max_age) {
    orgs[i] = o;
    if (claim(i)) { die(0u, i, DIED_AGE); }
    return;
  }
  if (o.size < o.max_size) { o.size += 0.01 * o.max_size; }
  if (o.size >= 0.75 * o.max_size && atomicLoad(&counters[FREE]) > 0u) {
    let j = search(SEARCH_MATE, 0u, i, o);
    if (j != NONE && try_pair(i, j)) {
      for (var k = 0u; k < 4u; k++) { spawn(0u, plant_child(o, &r)); }
      o.size = o.size / 2.0;
      atomicStore(&locks[j * 3u + OWED], 1u);
    }
  }
  orgs[i] = o;
}
`;

const CONSUMERS = LIFE + `
override SPECIES: u32;

fn agent_child(o: Org, r: ptr<function, u32>) -> Org {
  let sp = params.species[SPECIES];
  var c: Org;
  c.pos = o.pos;
  c.prev = o.pos;
  c.size = mutate_size(o.size, params.size_mut, r);
  c.max_size = c.size;
  c.hue = mutate_hue(o.hue, params.hue_mut, r);
  c.energy = sp.start_energy;
  c.max_age = sp.max_age + sp.age_jitter * rand(r);
  c.dir = rand(r) * 6.2831853;
  c.speed = sp.speed * params.screen_factor + rand(r) - 0.5;
  c.prey = NONE;
  return c;
}

@compute @workgroup_size(64)
fn consumers(@builtin(global_invocation_id) g: vec3u) {
  let sp = params.species[SPECIES];
  if (g.x >= sp.cap) { return; }
  let i = sp.base + g.x;
  var o = orgs[i];
  if (o.alive == 0u) { return; }
  var r = seed_for(i, 2u + SPECIES);
  if (atomicExchange(&locks[i * 3u + OWED], 0u) == 1u) { o.energy -= sp.repro; }
  o.age += 1.0;
  if (o.age >= o.max_age || o.energy <= 0.0) {
    orgs[i] = o;
    if (claim(i)) { die(SPECIES, i, select(DIED_STARVED, DIED_AGE, o.age >= o.max_age)); }
    return;
  }

  var has = false;
  var target_pos = vec2f(0.0);
  if (o.prey != NONE) {
    let t = orgs[o.prey];
    if (t.alive == 1u && t.gen == o.prey_gen && !claimed(o.prey)) {
      has = true;
      target_pos = t.pos;
    } else {
      o.prey = NONE;
    }
  }
  let deficit = sp.max_energy - o.energy;
  if (u32(o.age) % 20u == 0u) {
    o.prey = NONE;
    has = false;
    if (deficit >= sp.bite) {
      let f = search(SEARCH_FOOD, SPECIES, i, o);
      if (f != NONE) {
        o.prey = f;
        o.prey_gen = orgs[f].gen;
        has = true;
        target_pos = orgs[f].pos;
      }
    }
  }

  if (has) {
    let d = wrap_delta(target_pos - o.pos);
    let want = atan2(d.y, d.x);
    if (params.turn <= 0.0) {
      o.dir = want;
    } else {
      let diff = atan2(sin(want - o.dir), cos(want - o.dir));
      o.dir += clamp(diff, -params.turn, params.turn);
    }
  } else if (deficit < sp.bite) {
    let k = (sp.bite - deficit) / sp.bite / 4.0;
    o.dir += sp.turn_sign * k * k;
  } else {
    let k = o.energy / sp.max_energy / 4.0;
    o.dir -= sp.turn_sign * k * k;
  }
  var speed = o.speed;
  if (o.energy >= sp.max_energy * 0.25) { speed = o.speed * sp.max_energy * 0.25 / o.energy; }
  o.prev = o.pos;
  o.pos = wrap(o.pos + speed * vec2f(cos(o.dir), sin(o.dir)));
  o.energy -= sp.move_energy;

  var ate = false;
  if (has && sp.max_energy - o.energy >= sp.bite && length(wrap_delta(target_pos - o.pos)) <= 1.0) {
    if (claim(o.prey)) {
      o.energy += sp.bite;
      die(sp.food, o.prey, DIED_EATEN);
      ate = true;
    }
    o.prey = NONE;
  }
  if (ate && o.energy >= sp.repro && o.age >= o.max_age * sp.mate_age
      && atomicLoad(&counters[FREE + SPECIES]) > 0u) {
    let j = search(SEARCH_MATE, SPECIES, i, o);
    if (j != NONE && try_pair(i, j)) {
      spawn(SPECIES, agent_child(o, &r));
      spawn(SPECIES, agent_child(o, &r));
      o.energy -= sp.repro;
      atomicStore(&locks[j * 3u + OWED], 1u);
    }
  }
  orgs[i] = o;
}
`;

const COMMIT = COMMON + `
@group(0) @binding(1) var<storage, read_write> orgs: array<Org>;
@group(0) @binding(2) var<storage, read_write> locks: array<u32>;
@group(0) @binding(3) var<storage, read_write> counters: array<u32>;
@group(0) @binding(9) var<storage, read_write> free: array<u32>;
@group(0) @binding(10) var<storage, read_write> births: array<Org>;
@group(0) @binding(11) var<storage, read> deaths: array<Death>;

@compute @workgroup_size(64)
fn push_deaths(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= params.total) { return; }
  let s = species_of(g.x);
  let sp = params.species[s];
  let k = g.x - sp.base;
  if (k >= min(counters[DEATHS + s], sp.cap)) { return; }
  let slot = deaths[g.x].slot;
  orgs[slot].alive = 0u;
  orgs[slot].gen += 1u;
  free[sp.base + counters[FREE + s] + k] = slot;
}

@compute @workgroup_size(64)
fn pop_births(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= params.total) { return; }
  let s = species_of(g.x);
  let sp = params.species[s];
  let k = g.x - sp.base;
  let avail = counters[FREE + s] + min(counters[DEATHS + s], sp.cap);
  if (k >= min(counters[BIRTHS + s], sp.cap)) { return; }
  // A birth with no free slot is dropped; alive = 0 keeps it off the birth marks.
  births[g.x].alive = u32(k < avail);
  if (k >= avail) { return; }
  let slot = free[sp.base + avail - 1u - k];
  var c = births[g.x];
  c.gen = orgs[slot].gen;
  c.alive = 1u;
  orgs[slot] = c;
  locks[slot * 3u + CLAIMED] = 0u;
  locks[slot * 3u + MATED] = 0u;
  locks[slot * 3u + OWED] = 0u;
}

@compute @workgroup_size(1)
fn finalize() {
  for (var s = 0u; s < 3u; s++) {
    let cap = params.species[s].cap;
    let avail = counters[FREE + s] + min(counters[DEATHS + s], cap);
    counters[FREE + s] = avail - min(min(counters[BIRTHS + s], cap), avail);
  }
}
`;
```
- [ ] **Step 4: Append the simulation section**

Append this section to the end of the `<script type="module" id="core">` block, immediately before its closing `</script>`:

```js
// ---------------------------------------------------------------- simulation

export async function shaderErrors(modules) {
	const errors = [];
	for (const module of modules) {
		const info = await module.getCompilationInfo();
		for (const m of info.messages) {
			if (m.type === 'error') errors.push(`line ${m.lineNum}:${m.linePos} ${m.message}`);
		}
	}
	if (errors.length) throw new Error(`shader compile failed:\n${errors.join('\n')}`);
}

const STORAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;

export const PASSES = ['grid', 'plants', 'animals', 'predators', 'commit'];

export function screenFactor(world) {
	return Math.max(1, Math.sqrt((world[0] * world[1]) / (1920 * 1080)));
}

function gridFor(world, radius) {
	return [Math.max(1, Math.floor(world[0] / radius)), Math.max(1, Math.floor(world[1] / radius))];
}

function speciesRows(v) {
	const caps = [v.plantCap, v.animalCap, v.predatorCap];
	const base = [0, caps[0], caps[0] + caps[1]];
	const row = (s, p, extra) => ({
		base: base[s], cap: caps[s], pad: 0,
		max_age: v[`${p}MaxAge`], ...extra,
	});
	const consumer = (s, p, food, sign, mateAge, jitter) => row(s, p, {
		food, turn_sign: sign, age_jitter: jitter, mate_age: mateAge,
		move_energy: v[`${p}MoveEnergy`], start_energy: v[`${p}StartEnergy`],
		bite: v[`${p}Bite`], max_energy: v[`${p}MaxEnergy`], repro: v[`${p}Repro`],
		speed: v[`${p}Speed`], diet_size: v[`${p}DietSize`], diet_hue: v[`${p}DietHue`],
	});
	return [
		row(0, 'plant', {
			food: NONE, turn_sign: 0, age_jitter: 500, mate_age: 0, move_energy: 0, start_energy: 0,
			bite: 0, max_energy: 0, repro: 0, speed: 0, diet_size: 0, diet_hue: 0,
		}),
		consumer(1, 'animal', 0, 1, 1 / 8, 250),
		consumer(2, 'predator', 1, -1, 1 / 6, 500),
	];
}

/** The Params uniform for one frame. */
export function paramsFor(v, world, frame, seed) {
	const grid = gridFor(world, v.radius);
	const species = speciesRows(v);
	return {
		world, frame, seed, grid,
		cells: grid[0] * grid[1],
		total: v.plantCap + v.animalCap + v.predatorCap,
		radius: v.radius, turn: v.turn, screen_factor: screenFactor(world),
		size_mut: v.sizeMutation, start_size: v.startSize, min_size: v.minSize, max_size: v.maxSize,
		hue_mut: v.hueMutation, mate_hue: v.mateHue, food_offset: v.foodHueOffset,
		budget: v.searchBudget, species,
	};
}

/** A random starting population: 20% of plant capacity, 10% of the others (at least two each), hues one food offset apart. */
export function seedPopulation(v, world, random = Math.random) {
	const sf = screenFactor(world);
	const plantHue = Math.floor(random() * 360);
	const hues = [plantHue, plantHue + v.foodHueOffset, plantHue + 2 * v.foodHueOffset];
	const clamp = (x) => Math.min(v.maxSize, Math.max(v.minSize, x));
	const size = () => clamp(v.startSize + random() * v.sizeMutation * 2 - v.sizeMutation);
	const hue = (s) => (((hues[s] + (random() - 0.5) * v.hueMutation) % 360) + 360) % 360;
	const at = () => [random() * world[0], random() * world[1]];
	const plant = () => {
		const pos = at();
		const s = size();
		return { pos, prev: pos, size: s / 2, max_size: s, hue: hue(0), max_age: v.plantMaxAge + 500 * random() };
	};
	const agent = (s, p, jitter) => () => {
		const pos = at();
		const z = size();
		return {
			pos, prev: pos, size: z, max_size: z, hue: hue(s),
			energy: v[`${p}StartEnergy`], max_age: v[`${p}MaxAge`] + jitter * random(),
			dir: random() * Math.PI * 2, speed: v[`${p}Speed`] * sf + random() - 0.5,
		};
	};
	const count = (cap, share) => Math.min(cap, Math.max(2, Math.floor(cap * share)));
	return [
		Array.from({ length: count(v.plantCap, 0.2) }, plant),
		Array.from({ length: count(v.animalCap, 0.1) }, agent(1, 'animal', 250)),
		Array.from({ length: count(v.predatorCap, 0.1) }, agent(2, 'predator', 500)),
	];
}

const BLANK_ORG = {
	pos: [0, 0], prev: [0, 0], dir: 0, speed: 0, energy: 0, age: 0, max_age: 0,
	size: 0, max_size: 0, hue: 0, prey: NONE, prey_gen: 0, gen: 0, alive: 0,
};

export class Sim {
	constructor(device) {
		this.device = device;
		this.frame = 0;
		this.seed = (Math.random() * 2 ** 32) >>> 0;
		this.modules = new Map();
		const compute = (code, entryPoint, constants) => {
			if (!this.modules.has(code)) this.modules.set(code, device.createShaderModule({ code }));
			return device.createComputePipeline({
				layout: 'auto',
				compute: { module: this.modules.get(code), entryPoint, constants },
			});
		};
		this.pipelines = {
			gridCount: compute(GRID, 'grid_count'),
			scanBlocks: compute(SCAN, 'scan_blocks'),
			scanSums: compute(SCAN, 'scan_sums'),
			scanAdd: compute(SCAN, 'scan_add'),
			gridScatter: compute(SCATTER, 'grid_scatter'),
			plants: compute(PLANTS, 'plants'),
			animals: compute(CONSUMERS, 'consumers', { SPECIES: 1 }),
			predators: compute(CONSUMERS, 'consumers', { SPECIES: 2 }),
			pushDeaths: compute(COMMIT, 'push_deaths'),
			popBirths: compute(COMMIT, 'pop_births'),
			finalize: compute(COMMIT, 'finalize'),
		};
		this.uniform = device.createBuffer({ size: PARAMS.size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.counters = device.createBuffer({ size: COUNTERS * 4, usage: STORAGE });
	}

	/** Throws every shader compile error, with line numbers. */
	async check() {
		await shaderErrors(this.modules.values());
	}

	/** Start a run: size every buffer from the capacities and load `population` (one array per species). */
	restart(values, world, population = seedPopulation(values, world)) {
		const caps = [values.plantCap, values.animalCap, values.predatorCap];
		const base = [0, caps[0], caps[0] + caps[1]];
		const total = caps[0] + caps[1] + caps[2];
		this.values = values;
		this.world = world;
		this.total = total;
		this.frame = 0;
		for (const b of ['orgs', 'locks', 'free', 'births', 'deaths', 'rank', 'sorted']) this[b]?.destroy();
		const make = (size) => this.device.createBuffer({ size: Math.max(16, size), usage: STORAGE });
		this.orgs = make(total * ORG.size);
		this.locks = make(total * 12);
		this.free = make(total * 4);
		this.births = make(total * ORG.size);
		this.deaths = make(total * DEATH.size);
		this.rank = make(total * 4);
		this.sorted = make(total * 4);

		const orgs = new DataView(new ArrayBuffer(total * ORG.size));
		const free = new Uint32Array(total);
		const counters = new Uint32Array(COUNTERS);
		for (let s = 0; s < 3; s++) {
			const list = population[s];
			if (list.length > caps[s]) throw new Error(`species ${s}: ${list.length} organisms exceed capacity ${caps[s]}`);
			for (let k = 0; k < caps[s]; k++) {
				const org = k < list.length ? { ...BLANK_ORG, ...list[k], alive: 1 } : BLANK_ORG;
				ORG.pack(org, orgs, (base[s] + k) * ORG.size);
			}
			// The stack top is the last entry, so the lowest free slots are taken first.
			for (let k = caps[s] - 1, n = 0; k >= list.length; k--, n++) free[base[s] + n] = base[s] + k;
			counters[FREE + s] = caps[s] - list.length;
		}
		this.device.queue.writeBuffer(this.orgs, 0, orgs.buffer);
		this.device.queue.writeBuffer(this.free, 0, free);
		this.device.queue.writeBuffer(this.counters, 0, counters);
		this.resize(world);
	}

	/** New world size: rebuild the grid buffers, which hold no state between frames. */
	resize(world) {
		this.world = world;
		for (const b of ['cellCount', 'cellStart', 'blocks']) this[b]?.destroy();
		// The grid is sized for the radius floor of 8 px, so any radius fits.
		const n = 3 * Math.ceil(world[0] / 8) * Math.ceil(world[1] / 8);
		const make = (size) => this.device.createBuffer({ size, usage: STORAGE });
		this.cellCount = make(n * 4);
		this.cellStart = make((n + 1) * 4);
		this.blocks = make(Math.ceil(n / 256) * 4);
		this.groups = this.bindGroups();
	}

	bindGroups() {
		const buffers = {
			0: this.uniform, 1: this.orgs, 2: this.locks, 3: this.counters, 4: this.cellCount,
			5: this.cellStart, 6: this.rank, 7: this.sorted, 8: this.blocks, 9: this.free,
			10: this.births, 11: this.deaths,
		};
		const groups = {};
		for (const [name, pipeline] of Object.entries(this.pipelines)) {
			const layout = pipeline.getBindGroupLayout(0);
			const used = USES[name];
			groups[name] = this.device.createBindGroup({
				layout,
				entries: used.map((binding) => ({ binding, resource: { buffer: buffers[binding] } })),
			});
		}
		return groups;
	}

	/** Encode one frame's passes; `passes` selects a subset for tests. */
	step(encoder, passes = PASSES) {
		const p = paramsFor(this.values, this.world, this.frame, this.seed);
		const data = new DataView(new ArrayBuffer(PARAMS.size));
		PARAMS.pack(p, data);
		this.device.queue.writeBuffer(this.uniform, 0, data.buffer);
		this.frame++;
		this.params = p;

		const n = p.cells * 3;
		const run = (name, x) => {
			const pass = encoder.beginComputePass();
			pass.setPipeline(this.pipelines[name]);
			pass.setBindGroup(0, this.groups[name]);
			pass.dispatchWorkgroups(x);
			pass.end();
		};
		const per64 = (k) => Math.max(1, Math.ceil(k / 64));
		encoder.clearBuffer(this.counters, BIRTHS * 4, 6 * 4);
		if (passes.includes('grid')) {
			encoder.clearBuffer(this.cellCount, 0, n * 4);
			run('gridCount', per64(p.total));
			run('scanBlocks', Math.ceil(n / 256));
			run('scanSums', 1);
			run('scanAdd', Math.ceil(n / 256));
			run('gridScatter', per64(p.total));
		}
		if (passes.includes('plants')) run('plants', per64(p.species[0].cap));
		if (passes.includes('animals')) run('animals', per64(p.species[1].cap));
		if (passes.includes('predators')) run('predators', per64(p.species[2].cap));
		if (passes.includes('commit')) {
			run('pushDeaths', per64(p.total));
			run('popBirths', per64(p.total));
			run('finalize', 1);
		}
	}
}

/** Which bindings each pipeline's shader declares. */
const USES = {
	gridCount: [0, 1, 4, 6],
	scanBlocks: [0, 4, 5, 8],
	scanSums: [0, 8],
	scanAdd: [0, 4, 5, 8],
	gridScatter: [0, 1, 5, 6, 7],
	plants: [0, 1, 2, 3, 5, 7, 10, 11],
	animals: [0, 1, 2, 3, 5, 7, 10, 11],
	predators: [0, 1, 2, 3, 5, 7, 10, 11],
	pushDeaths: [0, 1, 3, 9, 11],
	popBirths: [0, 1, 2, 3, 9, 10],
	finalize: [0, 3],
};
```
- [ ] **Step 5: Run the tests to see them pass**

Run: `deno test --allow-read tests/`
Expected: PASS, 19 tests (3 settings, 2 sim, 2 grid, 12 life).

If `every shader compiles` fails, its message gives the WGSL line. Note that `PARAMS.wgsl` emits `@align(16)` before the `species` array.

---

### Task 3: Renderer

**Files:**
- Modify: `ecosystem/ecosystem.html`, appending the `rendering` section to the core script
- Test: `ecosystem/tests/render.test.js`

**Interfaces:**
- Consumes: `Sim` and its buffers `uniform`, `orgs`, `counters`, `births`, `deaths` and `total`; `RENDER`; `shaderErrors` (Task 2)
- Produces: `lookFor(values, scale)`
- Produces: `class Renderer`, with `constructor(device, format)`, `check()`, `resize([w, h])`, `attach(sim)`, `setLook(values, scale)`, `fade(encoder)`, `paint(encoder)`, `present(encoder, view)` and `draw(encoder, view)`. Its fields: `trail`, `trailView`, `size` and `clear`.

- [ ] **Step 1: Write the failing tests**

`tests/render.test.js`:

```js
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { gpu, loadCore, run, simWith } from './harness.js';

const core = await loadCore();
const device = await gpu();

async function readTrail(renderer) {
	const [w, h] = renderer.size;
	const bytesPerRow = Math.ceil((w * 8) / 256) * 256;
	const buffer = device.createBuffer({ size: bytesPerRow * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	const encoder = device.createCommandEncoder();
	encoder.copyTextureToBuffer({ texture: renderer.trail }, { buffer, bytesPerRow }, [w, h]);
	device.queue.submit([encoder.finish()]);
	await buffer.mapAsync(GPUMapMode.READ);
	const all = new Float16Array(buffer.getMappedRange().slice(0));
	return (x, y) => Array.from(all.slice((y * bytesPerRow) / 2 + x * 4, (y * bytesPerRow) / 2 + x * 4 + 4));
}

Deno.test('fade: a float trail faded at 0.02 reaches true black', async () => {
	const renderer = new core.Renderer(device, 'rgba8unorm');
	await renderer.check();
	renderer.resize([4, 4]);
	renderer.setLook({ ...core.defaults(), fade: 0.02 }, 1);
	const encoder = device.createCommandEncoder();
	encoder.beginRenderPass({ colorAttachments: [{ view: renderer.trailView, loadOp: 'clear', clearValue: [1, 1, 1, 1], storeOp: 'store' }] }).end();
	renderer.clear = false;
	for (let f = 0; f < 2000; f++) renderer.fade(encoder);
	device.queue.submit([encoder.finish()]);
	const at = await readTrail(renderer);
	assertEquals(at(2, 2).slice(0, 3), [0, 0, 0]);
});

Deno.test('paint: a live animal leaves colour; a hidden plant leaves none until shown', async () => {
	const world = [40, 40];
	const plant = { pos: [30, 30], prev: [30, 30], size: 3, max_size: 3, hue: 200, max_age: 1e6 };
	const animal = { pos: [10, 10], prev: [10, 10], size: 3, max_size: 3, hue: 80, energy: 40, max_age: 1e6, speed: 0 };
	const sim = await simWith(core, device, { plantCap: 4, animalCap: 2, predatorCap: 2, radius: 13 }, [[plant], [animal], []], world);
	const renderer = new core.Renderer(device, 'rgba8unorm');
	renderer.resize([80, 80]);
	renderer.attach(sim);
	const target = device.createTexture({ size: [80, 80], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
	await run(device, sim, ['grid']);
	const draw = (values) => {
		renderer.setLook({ ...core.defaults(), ...values }, 2);
		const encoder = device.createCommandEncoder();
		renderer.draw(encoder, target.createView());
		device.queue.submit([encoder.finish()]);
		return readTrail(renderer);
	};
	let at = await draw({ fade: 1, showPlants: false });
	assert(at(20, 20)[0] + at(20, 20)[1] + at(20, 20)[2] > 0, 'animal not painted');
	assertEquals(at(60, 60).slice(0, 3), [0, 0, 0]);
	at = await draw({ fade: 1, showPlants: true, blend: 'normal', colour: 'solid' });
	assert(at(60, 60)[0] + at(60, 60)[1] + at(60, 60)[2] > 0, 'plant not painted');
});

Deno.test('marks: a kill flashes only when kill marks are on', async () => {
	const world = [40, 40];
	const predator = { pos: [10, 10], prev: [10, 10], size: 3, max_size: 3, hue: 250, energy: 100, max_age: 1e6, age: 19, speed: 0, prey: core.NONE };
	const prey = { pos: [10.4, 10], prev: [10.4, 10], size: 3, max_size: 3, hue: 130, energy: 200, max_age: 1e6, age: 5, speed: 0, prey: core.NONE };
	const values = { plantCap: 4, animalCap: 2, predatorCap: 2, radius: 13, predatorDietHue: 3 };
	const target = device.createTexture({ size: [80, 80], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
	const ring = async (markKills) => {
		const sim = await simWith(core, device, values, [[], [prey], [predator]], world);
		await run(device, sim, ['grid', 'plants', 'animals', 'predators']);
		const renderer = new core.Renderer(device, 'rgba8unorm');
		renderer.resize([80, 80]);
		renderer.attach(sim);
		renderer.setLook({ ...core.defaults(), fade: 1, blend: 'normal', markKills }, 2);
		const encoder = device.createCommandEncoder();
		renderer.draw(encoder, target.createView());
		device.queue.submit([encoder.finish()]);
		const at = await readTrail(renderer);
		return at(20 + 16, 20).slice(0, 3).reduce((a, b) => a + b, 0);
	};
	assert(await ring(true) > 0, 'no flash with kill marks on');
	assertEquals(await ring(false), 0);
});
```
- [ ] **Step 2: Run them to see them fail**

Run: `deno test --allow-read tests/render.test.js`
Expected: FAIL with `TypeError: core.Renderer is not a constructor`.

- [ ] **Step 3: Append the rendering section**

Append this section to the end of the `<script type="module" id="core">` block, immediately before its closing `</script>`:

```js
// ---------------------------------------------------------------- rendering

const LOOK = `${RENDER.wgsl}
@group(0) @binding(12) var<uniform> look: Render;
`;

const PAINT = COMMON + LOOK + `
@group(0) @binding(1) var<storage, read> orgs: array<Org>;
@group(0) @binding(3) var<storage, read> counters: array<u32>;
@group(0) @binding(10) var<storage, read> births: array<Org>;
@group(0) @binding(11) var<storage, read> deaths: array<Death>;

struct V {
  @builtin(position) clip: vec4f,
  @location(0) color: vec4f,
  @location(1) @interpolate(flat) a: vec2f,
  @location(2) @interpolate(flat) b: vec2f,
  @location(3) @interpolate(flat) shape: vec2f,
}

const CORNERS = array(vec2f(-1, -1), vec2f(1, -1), vec2f(-1, 1), vec2f(-1, 1), vec2f(1, -1), vec2f(1, 1));

fn hsl(h: f32, s: f32, l: f32) -> vec3f {
  let k = (vec3f(0.0, 8.0, 4.0) + h / 30.0) % 12.0;
  let a = s * min(l, 1.0 - l);
  return l - a * clamp(min(k - 3.0, 9.0 - k), vec3f(-1.0), vec3f(1.0));
}

fn hidden() -> V {
  var out: V;
  out.clip = vec4f(2.0, 2.0, 2.0, 1.0);
  return out;
}

// A round-capped stroke from a to b (device px) with half-width w, one pixel padded for coverage.
fn quad(a: vec2f, b: vec2f, w: f32, v: u32, color: vec4f, ring: f32) -> V {
  let axis = b - a;
  let len = length(axis);
  let t = select(vec2f(1.0, 0.0), axis / len, len > 1e-4);
  let n = vec2f(-t.y, t.x);
  let c = CORNERS[v];
  let r = w + 1.0;
  let p = select(a - t * r, b + t * r, c.x > 0.0) + n * r * c.y;
  let size = params.world * look.scale;
  var out: V;
  out.clip = vec4f(p.x / size.x * 2.0 - 1.0, 1.0 - p.y / size.y * 2.0, 0.0, 1.0);
  out.color = color;
  out.a = a;
  out.b = b;
  out.shape = vec2f(w, ring);
  return out;
}

fn org_color(o: Org, s: u32) -> vec4f {
  let sat = min(1.25 - o.age / o.max_age, 1.0);
  if (s == 0u) {
    return vec4f(hsl(o.hue, sat, 0.6 - 0.4 * o.age / o.max_age), 0.75);
  }
  let e = o.energy / params.species[s].max_energy;
  if (look.colour == 0u) {
    let factor = min(1.0 / o.size, 0.5);
    return vec4f(hsl(o.hue, sat, 0.75 * e), max(factor * (1.0 - e), 0.1));
  }
  return vec4f(hsl(o.hue, sat, 0.2 + 0.4 * e), 0.75);
}

@vertex
fn stroke(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> V {
  let o = orgs[i];
  let s = species_of(i);
  if (o.alive == 0u || (s == 0u && look.show_plants == 0u)) { return hidden(); }
  let d = o.pos - o.prev;
  let b = o.pos * look.scale;
  var a = b;
  let wrapped = abs(d.x) > params.world.x * 0.5 || abs(d.y) > params.world.y * 0.5;
  if (look.stroke == 1u && s != 0u && !wrapped) { a = o.prev * look.scale; }
  let w = o.size * (1.0 + look.speed_width * length(d)) * look.scale;
  return quad(a, b, w, v, org_color(o, s), 0.0);
}

@vertex
fn mark(@builtin(vertex_index) v: u32, @builtin(instance_index) k: u32) -> V {
  let total = params.total;
  if (k < total) {
    let s = species_of(k);
    let sp = params.species[s];
    if (s == 0u || k - sp.base >= min(counters[DEATHS + s], sp.cap)) { return hidden(); }
    let d = deaths[k];
    let p = d.pos * look.scale;
    if (d.kind == DIED_EATEN && (look.marks & 1u) != 0u) {
      return quad(p, p, 4.0 * d.size * look.scale, v, vec4f(hsl(d.hue, 1.0, 0.8), 0.8), 0.0);
    }
    if (d.kind == DIED_STARVED && (look.marks & 2u) != 0u) {
      return quad(p, p, 3.0 * d.size * look.scale, v, vec4f(0.0, 0.0, 0.0, 0.7), 1.0);
    }
    return hidden();
  }
  let j = k - total;
  let s = species_of(j);
  let sp = params.species[s];
  if (s == 0u || (look.marks & 4u) == 0u || j - sp.base >= min(counters[BIRTHS + s], sp.cap)) { return hidden(); }
  let c = births[j];
  if (c.alive == 0u) { return hidden(); }
  let p = c.pos * look.scale;
  return quad(p, p, c.size * look.scale, v, vec4f(hsl(c.hue, 1.0, 0.7), 0.9), 0.0);
}

@fragment
fn paint(in: V) -> @location(0) vec4f {
  let ab = in.b - in.a;
  let t = clamp(dot(in.clip.xy - in.a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  let d = length(in.clip.xy - (in.a + ab * t));
  var cover = 1.0 - smoothstep(in.shape.x - 0.5, in.shape.x + 0.5, d);
  if (in.shape.y > 0.5) { cover = 1.0 - smoothstep(0.5, 1.5, abs(d - in.shape.x)); }
  if (cover <= 0.0) { discard; }
  return vec4f(in.color.rgb, in.color.a * cover);
}
`;

const SCREEN = LOOK + `
@group(0) @binding(13) var trail: texture_2d<f32>;

@vertex
fn full(@builtin(vertex_index) v: u32) -> @builtin(position) vec4f {
  let p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[v], 0.0, 1.0);
}

@fragment
fn fade() -> @location(0) vec4f {
  return vec4f(0.0, 0.0, 0.0, look.fade);
}

@fragment
fn present(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let c = textureLoad(trail, vec2i(p.xy), 0).rgb;
  return vec4f(1.0 - exp(-look.exposure * c), 1.0);
}
`;

const TRAIL = 'rgba16float';
const BLENDS = {
	normal: {
		color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
		alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
	},
	additive: {
		color: { srcFactor: 'src-alpha', dstFactor: 'one' },
		alpha: { srcFactor: 'one', dstFactor: 'one' },
	},
	fade: {
		color: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' },
		alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' },
	},
};

/** The look uniform from the settings; `scale` is device pixels per world pixel. */
export function lookFor(v, scale) {
	return {
		scale, fade: v.fade, speed_width: v.speedWidth, exposure: v.exposure,
		stroke: v.stroke === 'segments' ? 1 : 0,
		colour: v.colour === 'hunger' ? 0 : 1,
		show_plants: v.showPlants ? 1 : 0,
		marks: (v.markKills ? 1 : 0) | (v.markStarvation ? 2 : 0) | (v.markBirths ? 4 : 0),
	};
}

export class Renderer {
	constructor(device, format) {
		this.device = device;
		const paint = device.createShaderModule({ code: PAINT });
		const screen = device.createShaderModule({ code: SCREEN });
		this.modules = [paint, screen];
		const pipeline = (module, vertex, fragment, format, blend) => device.createRenderPipeline({
			layout: 'auto',
			vertex: { module, entryPoint: vertex },
			fragment: { module, entryPoint: fragment, targets: [{ format, blend }] },
		});
		this.pipelines = {
			normal: pipeline(paint, 'stroke', 'paint', TRAIL, BLENDS.normal),
			additive: pipeline(paint, 'stroke', 'paint', TRAIL, BLENDS.additive),
			mark: pipeline(paint, 'mark', 'paint', TRAIL, BLENDS.normal),
			fade: pipeline(screen, 'full', 'fade', TRAIL, BLENDS.fade),
			present: pipeline(screen, 'full', 'present', format),
		};
		this.look = device.createBuffer({ size: RENDER.size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.values = null;
	}

	async check() {
		await shaderErrors(this.modules);
	}

	/** A new trail texture of `size` device pixels; the trails start black. */
	resize(size) {
		this.trail?.destroy();
		this.size = size;
		this.trail = this.device.createTexture({
			size, format: TRAIL,
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
		});
		this.trailView = this.trail.createView();
		this.groups = { ...this.groups, ...this.screenGroups() };
		this.clear = true;
	}

	screenGroups() {
		const group = (name, entries) => this.device.createBindGroup({ layout: this.pipelines[name].getBindGroupLayout(0), entries });
		const look = { binding: 12, resource: { buffer: this.look } };
		return {
			fade: group('fade', [look]),
			present: group('present', [look, { binding: 13, resource: this.trailView }]),
		};
	}

	/** Bind the simulation's buffers; call after every Sim.restart. */
	attach(sim) {
		const buffer = (binding, b) => ({ binding, resource: { buffer: b } });
		const group = (name, entries) => this.device.createBindGroup({ layout: this.pipelines[name].getBindGroupLayout(0), entries });
		const stroke = [buffer(0, sim.uniform), buffer(1, sim.orgs), buffer(12, this.look)];
		this.groups = {
			...this.groups,
			normal: group('normal', stroke),
			additive: group('additive', stroke),
			mark: group('mark', [buffer(0, sim.uniform), buffer(3, sim.counters), buffer(10, sim.births), buffer(11, sim.deaths), buffer(12, this.look)]),
		};
		this.sim = sim;
	}

	setLook(values, scale) {
		this.values = values;
		const data = new DataView(new ArrayBuffer(RENDER.size));
		RENDER.pack(lookFor(values, scale), data);
		this.device.queue.writeBuffer(this.look, 0, data.buffer);
	}

	fade(encoder) {
		const pass = encoder.beginRenderPass({
			colorAttachments: [{ view: this.trailView, loadOp: this.clear ? 'clear' : 'load', clearValue: [0, 0, 0, 0], storeOp: 'store' }],
		});
		this.clear = false;
		pass.setPipeline(this.pipelines.fade);
		pass.setBindGroup(0, this.groups.fade);
		pass.draw(3);
		pass.end();
	}

	paint(encoder) {
		const pass = encoder.beginRenderPass({
			colorAttachments: [{ view: this.trailView, loadOp: 'load', storeOp: 'store' }],
		});
		const blend = this.values.blend;
		pass.setPipeline(this.pipelines[blend]);
		pass.setBindGroup(0, this.groups[blend]);
		pass.draw(6, this.sim.total);
		const v = this.values;
		if (v.markKills || v.markStarvation || v.markBirths) {
			pass.setPipeline(this.pipelines.mark);
			pass.setBindGroup(0, this.groups.mark);
			pass.draw(6, 2 * this.sim.total);
		}
		pass.end();
	}

	present(encoder, target) {
		const pass = encoder.beginRenderPass({
			colorAttachments: [{ view: target, loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }],
		});
		pass.setPipeline(this.pipelines.present);
		pass.setBindGroup(0, this.groups.present);
		pass.draw(3);
		pass.end();
	}

	draw(encoder, target) {
		this.fade(encoder);
		this.paint(encoder);
		this.present(encoder, target);
	}
}
```
- [ ] **Step 4: Run the tests to see them pass**

Run: `deno test --allow-read tests/`
Expected: PASS, 22 tests.

---

### Task 4: App, census and smoke test

**Files:**
- Modify: `ecosystem/ecosystem.html`, appending the `app` section to the core script
- Test: `ecosystem/tests/app.test.js`
- Create: `ecosystem/tests/smoke.js`

**Interfaces:**
- Consumes: `Sim`, `Renderer`, `SETTINGS`, `defaults`, `normalize`, `changeEffect`, `COUNTERS` and `FREE`
- Produces: `class Census`, with `constructor(device)`, `restarted()`, `capture(encoder, sim) → ticket|null` and `collect(ticket) → Promise<number[]|null>`
- Produces: `start(dom)`, where `dom` is `{ canvas, panel, form, readout, reset, restart, overlay }`

- [ ] **Step 1: Write the failing census test**

`tests/app.test.js`:

```js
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
```
- [ ] **Step 2: Run it to see it fail**

Run: `deno test --allow-read tests/app.test.js`
Expected: FAIL with `TypeError: core.Census is not a constructor`.

- [ ] **Step 3: Append the app section**

Append this section to the end of the `<script type="module" id="core">` block, immediately before its closing `</script>`:

```js
// ---------------------------------------------------------------- app

/** Population counts read back from the GPU, never more than one read in flight. */
export class Census {
	constructor(device) {
		this.device = device;
		this.staging = device.createBuffer({ size: COUNTERS * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
		this.pending = false;
		this.run = 0;
	}

	/** A new run: any read still in flight belongs to the old one. */
	restarted() {
		this.run++;
	}

	/** Encode a copy of the counters, unless a read is pending; returns the run it belongs to. */
	capture(encoder, sim) {
		if (this.pending) return null;
		this.pending = true;
		encoder.copyBufferToBuffer(sim.counters, 0, this.staging, 0, COUNTERS * 4);
		return { run: this.run, caps: sim.params.species.map((s) => s.cap) };
	}

	/** Alive counts per species after the submitted copy lands, or null when a restart overtook it. */
	async collect(ticket) {
		await this.staging.mapAsync(GPUMapMode.READ);
		const counters = new Uint32Array(this.staging.getMappedRange().slice(0));
		this.staging.unmap();
		this.pending = false;
		if (ticket.run !== this.run) return null;
		return ticket.caps.map((cap, s) => cap - counters[FREE + s]);
	}
}

class App {
	constructor(device, context, format, sim, renderer, dom) {
		Object.assign(this, { device, context, format, sim, renderer, dom });
		this.values = defaults();
		this.census = new Census(device);
		this.counts = null;
		this.buildPanel();
		this.resize();
		this.restart();
		addEventListener('resize', () => this.resize());
		dom.canvas.addEventListener('click', () => dom.panel.classList.toggle('open'));
		requestAnimationFrame(() => this.frame());
	}

	buildPanel() {
		const { form } = this.dom;
		this.inputs = new Map();
		const groups = new Map();
		for (const s of SETTINGS) {
			if (!groups.has(s.group)) {
				const fieldset = document.createElement('fieldset');
				fieldset.append(Object.assign(document.createElement('legend'), { textContent: s.group }));
				groups.set(s.group, fieldset);
				form.append(fieldset);
			}
			const label = document.createElement('label');
			label.append(s.label);
			let input;
			if (s.options) {
				input = document.createElement('select');
				for (const o of s.options) input.append(new Option(o, o));
			} else {
				input = document.createElement('input');
				input.type = typeof s.def === 'boolean' ? 'checkbox' : 'number';
				for (const k of ['min', 'max', 'step']) if (s[k] !== undefined) input[k] = s[k];
				if (input.type === 'number' && s.step === undefined) input.step = 'any';
			}
			input.id = s.id;
			label.append(input);
			groups.get(s.group).append(label);
			this.inputs.set(s.id, input);
			const commit = (event) => {
				if (s.apply === 'restart' && event.type === 'input') return;
				const raw = input.type === 'checkbox' ? input.checked : input.value;
				this.apply({ ...this.values, [s.id]: normalize(s, raw, this.values[s.id]) });
			};
			input.addEventListener('input', commit);
			input.addEventListener('change', commit);
		}
		this.dom.reset.addEventListener('click', () => this.apply(defaults()));
		this.dom.restart.addEventListener('click', () => this.restart());
		this.showValues();
	}

	showValues() {
		for (const [id, input] of this.inputs) {
			if (input.type === 'checkbox') input.checked = this.values[id];
			else if (document.activeElement !== input) input.value = this.values[id];
		}
	}

	apply(next) {
		const effect = changeEffect(this.values, next);
		this.values = next;
		this.showValues();
		if (effect === 'restart') this.restart();
		else if (effect === 'resize') this.resize();
		else this.renderer.setLook(next, this.scale);
		this.sim.values = next;
	}

	restart() {
		this.sim.restart(this.values, this.world);
		this.renderer.attach(this.sim);
		this.renderer.clear = true;
		this.census.restarted();
	}

	resize() {
		this.world = [innerWidth, innerHeight];
		const dpr = devicePixelRatio * this.values.resolution;
		const { canvas } = this.dom;
		canvas.width = Math.max(1, Math.round(innerWidth * dpr));
		canvas.height = Math.max(1, Math.round(innerHeight * dpr));
		this.scale = canvas.width / innerWidth;
		this.renderer.resize([canvas.width, canvas.height]);
		this.renderer.setLook(this.values, this.scale);
		if (this.sim.orgs) this.sim.resize(this.world);
	}

	frame() {
		const encoder = this.device.createCommandEncoder();
		this.sim.step(encoder);
		this.renderer.draw(encoder, this.context.getCurrentTexture().createView());
		const ticket = this.census.capture(encoder, this.sim);
		this.device.queue.submit([encoder.finish()]);
		if (ticket) this.census.collect(ticket).then((counts) => this.counted(counts));
		requestAnimationFrame(() => this.frame());
	}

	counted(counts) {
		if (!counts) return;
		this.counts = counts;
		if (counts[2] === 0) {
			this.restart();
			return;
		}
		const [plants, animals, predators] = counts;
		this.dom.readout.textContent = `Cycles: ${this.sim.frame}\nPlants: ${plants}\nAnimals: ${animals}\nPredators: ${predators}`;
	}
}

const UNSUPPORTED = 'WebGPU is unavailable. It needs Firefox 147 or later on an Apple Silicon Mac, Chrome or Edge 113 or later, or Safari 26 or later.';

export async function start(dom) {
	const fail = (message, reload = false) => {
		dom.overlay.querySelector('pre').textContent = message;
		dom.overlay.querySelector('button').hidden = !reload;
		dom.overlay.hidden = false;
	};
	try {
		if (!navigator.gpu) throw new Error(UNSUPPORTED);
		const adapter = await navigator.gpu.requestAdapter();
		if (!adapter) throw new Error(`${UNSUPPORTED} (no GPU adapter)`);
		const device = await adapter.requestDevice();
		device.addEventListener('uncapturederror', (e) => fail(`WebGPU error: ${e.error.message}`));
		device.lost.then((info) => fail(`The GPU device was lost: ${info.message || info.reason}`, true));
		const format = navigator.gpu.getPreferredCanvasFormat();
		const context = dom.canvas.getContext('webgpu');
		context.configure({ device, format, alphaMode: 'opaque' });
		const sim = new Sim(device);
		const renderer = new Renderer(device, format);
		await sim.check();
		await renderer.check();
		return new App(device, context, format, sim, renderer, dom);
	} catch (e) {
		fail(e.message);
	}
}

if (globalThis.document) {
	const $ = (id) => document.getElementById(id);
	start({
		canvas: $('ecosystem'), panel: $('panel'), form: $('settings'), readout: $('readout'),
		reset: $('reset'), restart: $('restart'), overlay: $('overlay'),
	});
}
```
- [ ] **Step 4: Run every test to see them pass, then lint**

Run: `deno test --allow-read tests/ && deno lint tests/`
Expected: PASS, 23 tests; lint reports no problems.

- [ ] **Step 5: Write the smoke test and run it**

`tests/smoke.js`:

```js
// Loads the page in headless Chrome and drives the panel; prints a screenshot path.
// Run: deno run -A tests/smoke.js

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PAGE = new URL('../ecosystem.html', import.meta.url).href;
const profile = await Deno.makeTempDir();
const chrome = new Deno.Command(CHROME, {
	args: ['--headless=new', '--enable-unsafe-webgpu', '--remote-debugging-port=9333', `--user-data-dir=${profile}`, '--window-size=1280,720', 'about:blank'],
	stdout: 'null',
	stderr: 'null',
}).spawn();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
	let targets = [];
	for (let k = 0; k < 50 && !targets.length; k++) {
		await sleep(200);
		targets = await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).catch(() => []);
	}
	const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
	await new Promise((r) => ws.onopen = r);
	let id = 0;
	const waiting = new Map();
	const errors = [];
	ws.onmessage = (m) => {
		const msg = JSON.parse(m.data);
		waiting.get(msg.id)?.(msg);
		if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description);
	};
	const send = (method, params = {}) => new Promise((r) => {
		waiting.set(++id, r);
		ws.send(JSON.stringify({ id, method, params }));
	});
	const page = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.result.value;
	const set = (key, value) => page(`(() => { const i = document.getElementById('${key}'); i.value = '${value}'; i.dispatchEvent(new Event('change')); })()`);
	const readout = () => page(`document.getElementById('readout').textContent`);
	const check = (ok, message) => {
		if (!ok) throw new Error(message);
		console.log(`ok  ${message}`);
	};

	await send('Runtime.enable');
	await send('Page.navigate', { url: PAGE });
	await sleep(4000);
	check(await page(`document.getElementById('overlay').hidden`), 'no error overlay');
	check(/Cycles: [1-9]/.test(await readout()), `frames run: ${JSON.stringify(await readout())}`);
	await page(`document.getElementById('ecosystem').click()`);
	check(await page(`document.getElementById('panel').classList.contains('open')`), 'a click opens the panel');
	await set('predatorCap', 7);
	await sleep(1500);
	check(/Predators: [1-7]\b/.test(await readout()), `a capacity change restarts the run: ${JSON.stringify(await readout())}`);
	await page(`document.getElementById('reset').click()`);
	check(await page(`document.getElementById('predatorCap').value`) === '500', 'reset restores the default capacity');
	check(errors.length === 0, `no exceptions ${errors.join('\n')}`);
	const shot = await send('Page.captureScreenshot', { format: 'png' });
	const out = await Deno.makeTempFile({ suffix: '.png' });
	await Deno.writeFile(out, Uint8Array.from(atob(shot.result.data), (c) => c.charCodeAt(0)));
	console.log(`screenshot ${out}`);
	ws.close();
} finally {
	chrome.kill();
}
```
Run: `deno run -A tests/smoke.js`
Expected: six `ok` lines (no error overlay, frames run, the panel opens, a capacity change restarts the run, reset restores the default, no exceptions), then a screenshot path. Open the screenshot to see the trails.

- [ ] **Step 6: Hand over for the check by eye**

Ask Chris to open `ecosystem/ecosystem.html` in Firefox and click the canvas to open the panel. Things to try:

- Fade 0
- Blend normal
- Stroke dots
- Turn rate 0.05
- Kill marks on
- Reset to defaults
