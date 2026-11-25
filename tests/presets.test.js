import { assert, assertEquals } from 'jsr:@std/assert@1';
import { loadCore } from './harness.js';

const core = await loadCore();
const { simulation: SIM, look: LOOK } = core.PRESET_IDS;

Deno.test('presets: simulation presets cover every setting but the look, model, breed flag and locks; look presets cover the look but its hue shift', () => {
	const rendering = core.SETTINGS.filter((s) => s.group === 'Rendering').map((s) => s.id);
	assertEquals(LOOK, rendering.filter((id) => id !== 'hueShift'));
	assertEquals(SIM, core.SETTINGS.map((s) => s.id).filter((id) => !rendering.includes(id) && id !== 'model' && id !== 'breed'));
});

const d = core.defaults();
// The ids of `list` among `ids`.
const only = (list, ids) => list.filter((id) => ids.includes(id));

Deno.test('presets: Default resets its own settings and their locks, keeping the model, breed flag and other locks', () => {
	const current = { ...d, radius: 61, exposure: 2.5, model: 'classic', breed: true, unlocked: ['radius'] };
	assertEquals(core.presetValues('Default', {}, current, SIM, true), { ...current, radius: d.radius, unlocked: only(d.unlocked, SIM) });
	assertEquals(core.presetValues('Default', {}, current, LOOK, true), { ...current, exposure: d.exposure, unlocked: ['radius', ...only(d.unlocked, LOOK)] });
});

Deno.test('presets: a simulation preset saves and applies only simulation settings and their locks', () => {
	const values = { ...d, radius: 61, exposure: 2.5, model: 'classic', breed: true, unlocked: ['radius', 'fade'] };
	const saved = core.savePreset({}, 'Dusk', values, SIM);
	assertEquals([Object.keys(saved.Dusk), saved.Dusk.unlocked], [[...SIM, 'unlocked'], ['radius']]);
	const current = { ...d, exposure: 1.5, breed: false, unlocked: ['searchBudget', 'exposure'] };
	assertEquals(core.presetValues('Dusk', saved, current, SIM, true), { ...current, radius: 61, unlocked: ['radius', 'exposure'] });
	const again = core.savePreset(saved, 'Dusk', { ...values, radius: 33 }, SIM);
	assertEquals([again.Dusk.radius, Object.keys(again)], [33, ['Dusk']]);
});

Deno.test('presets: a look preset saves and applies only rendering settings and their locks', () => {
	const saved = core.savePreset({}, 'Glow', { ...d, radius: 61, exposure: 2.5, fade: 0.02, unlocked: ['radius', 'fade'] }, LOOK);
	assertEquals([Object.keys(saved.Glow), saved.Glow.unlocked], [[...LOOK, 'unlocked'], ['fade']]);
	const current = { ...d, radius: 47, unlocked: ['searchBudget', 'exposure'] };
	assertEquals(core.presetValues('Glow', saved, current, LOOK, true), { ...current, exposure: 2.5, fade: 0.02, unlocked: ['searchBudget', 'fade'] });
});

Deno.test('presets: a preset saved without its locks loads its settings with the default locks', () => {
	const current = { ...d, unlocked: ['radius', 'exposure'] };
	assertEquals(core.presetValues('Old', { Old: { radius: 52 } }, current, SIM, true), { ...current, radius: 52, unlocked: [...only(d.unlocked, SIM), 'exposure'] });
});

Deno.test('presets: unticked, a preset applies only to unlocked settings and leaves every lock as it is', () => {
	const saved = core.savePreset({}, 'Dusk', { ...d, radius: 61, animalMaxAge: 157, unlocked: ['radius'] }, SIM);
	const looks = core.savePreset({}, 'Glow', { ...d, fade: 0.02, exposure: 2.5, unlocked: ['fade'] }, LOOK);
	// The radius and fade locked, the max age and exposure unlocked.
	const current = { ...d, radius: 47, animalMaxAge: 333, fade: 0.3, exposure: 0.7, unlocked: ['animalMaxAge', 'exposure'] };
	assertEquals(core.presetValues('Dusk', saved, current, SIM, false), { ...current, animalMaxAge: 157 });
	assertEquals(core.presetValues('Glow', looks, current, LOOK, false), { ...current, exposure: 2.5 });
	assertEquals(core.presetValues('Default', {}, current, SIM, false), { ...current, animalMaxAge: d.animalMaxAge });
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
	assertEquals(core.presetValues('toString', saved, core.defaults(), SIM, true).radius, 47);
});

Deno.test('presets: a preset saved under settings since renamed or removed keeps only today\'s', () => {
	const v = core.presetValues('Old', { Old: { radius: 52, hueMutation: 9, plantSeeds: 2 } }, core.defaults(), SIM, true);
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
