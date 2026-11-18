import { assert, assertEquals } from 'jsr:@std/assert@1';
import { loadCore } from './harness.js';

const core = await loadCore();
const { simulation: SIM, look: LOOK } = core.PRESET_IDS;

Deno.test('presets: simulation presets cover every setting but the look, model, breed flag and locks; look presets cover the look but its hue shift', () => {
	const rendering = core.SETTINGS.filter((s) => s.group === 'Rendering').map((s) => s.id);
	assertEquals(LOOK, rendering.filter((id) => id !== 'hueShift'));
	assertEquals(SIM, core.SETTINGS.map((s) => s.id).filter((id) => !rendering.includes(id) && id !== 'model' && id !== 'breed'));
});

Deno.test('presets: Default resets only its own settings, keeping the model, breed flag and locks', () => {
	const current = { ...core.defaults(), radius: 61, exposure: 2.5, model: 'classic', breed: true, unlocked: ['radius'] };
	assertEquals(core.presetValues('Default', {}, current, SIM), { ...current, radius: core.defaults().radius });
	assertEquals(core.presetValues('Default', {}, current, LOOK), { ...current, exposure: core.defaults().exposure });
});

Deno.test('presets: a simulation preset saves and applies only simulation settings', () => {
	const values = { ...core.defaults(), radius: 61, exposure: 2.5, model: 'classic', breed: true, unlocked: ['fade'] };
	const saved = core.savePreset({}, 'Dusk', values, SIM);
	assertEquals(Object.keys(saved.Dusk), SIM);
	const current = { ...core.defaults(), exposure: 1.5, breed: false, unlocked: ['searchBudget'] };
	assertEquals(core.presetValues('Dusk', saved, current, SIM), { ...current, radius: 61 });
	const again = core.savePreset(saved, 'Dusk', { ...values, radius: 33 }, SIM);
	assertEquals([again.Dusk.radius, Object.keys(again)], [33, ['Dusk']]);
});

Deno.test('presets: a look preset saves and applies only rendering settings', () => {
	const saved = core.savePreset({}, 'Glow', { ...core.defaults(), radius: 61, exposure: 2.5, fade: 0.02 }, LOOK);
	assertEquals(Object.keys(saved.Glow), LOOK);
	const current = { ...core.defaults(), radius: 47 };
	assertEquals(core.presetValues('Glow', saved, current, LOOK), { ...current, exposure: 2.5, fade: 0.02 });
});

Deno.test('presets: a blank name or a built-in name is refused', () => {
	for (const name of ['', 'Default']) assertEquals(core.savePreset({}, name, core.defaults(), SIM), null);
	assert(core.savePreset({}, 'Default 2', core.defaults(), SIM));
});

Deno.test('presets: a saved preset deletes; a built-in one, or an unknown name, is refused', () => {
	const saved = core.savePreset(core.savePreset({}, 'Dusk', core.defaults(), SIM), 'Dawn', core.defaults(), SIM);
	assertEquals(Object.keys(core.deletePreset(saved, 'Dusk')), ['Dawn']);
	for (const name of ['Default', 'Noon']) assertEquals(core.deletePreset(saved, name), null);
});

Deno.test('presets: a name that is also an object property saves and applies like any other', () => {
	const saved = core.savePreset({}, 'toString', { ...core.defaults(), radius: 47 }, SIM);
	assert(saved);
	assertEquals(core.presetValues('toString', saved, core.defaults(), SIM).radius, 47);
});

Deno.test('presets: a preset saved under settings since renamed or removed keeps only today\'s', () => {
	const v = core.presetValues('Old', { Old: { radius: 52, hueMutation: 9, plantSeeds: 2 } }, core.defaults(), SIM);
	assertEquals([v.radius, v.animalHueMutation], [52, core.defaults().animalHueMutation]);
	assertEquals(['hueMutation' in v, 'plantSeeds' in v], [false, false]);
});

Deno.test('panel: plants, animals and predators share a row for each setting they have in common, most shared first', () => {
	const rows = core.speciesTable();
	const row = (key) => rows.find((r) => r.key === key);
	assertEquals(Object.keys(row('Cap').cells), ['plant', 'animal', 'predator']);
	assertEquals([row('Cap').label, row('MaxAge').label], ['Capacity', 'Max age']);
	assertEquals(Object.keys(row('Thrust').cells), ['animal', 'predator']);
	assertEquals(Object.keys(row('Fear').cells), ['animal']);
	const shared = rows.map((r) => Object.keys(r.cells).length);
	assertEquals(shared, [...shared].sort((a, b) => b - a));
	// Within a share, the rows one model owns come after the rows both models have.
	const owned = rows.map((r) => Object.values(r.cells).some((s) => s.model));
	for (let k = 1; k < rows.length; k++) {
		if (shared[k] === shared[k - 1]) assert(owned[k] || !owned[k - 1], `${rows[k - 1].key} before ${rows[k].key}`);
	}
	const ids = rows.flatMap((r) => Object.values(r.cells).map((s) => s.id)).sort();
	const species = core.SETTINGS.filter((s) => ['Populations', 'Plants', 'Animals', 'Predators'].includes(s.group)).map((s) => s.id).sort();
	assertEquals(ids, species);
});
