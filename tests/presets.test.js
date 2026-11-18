import { assert, assertEquals } from 'jsr:@std/assert@1';
import { loadCore } from './harness.js';

const core = await loadCore();

Deno.test('presets: Default is the defaults, keeping the breed flag and locks', () => {
	const current = { ...core.defaults(), radius: 61, breed: true, unlocked: ['radius'] };
	assertEquals(core.presetValues('Default', {}, current), { ...core.defaults(), breed: true, unlocked: ['radius'] });
});

Deno.test('presets: a saved preset holds every setting but the breed flag and locks, and applies over the defaults', () => {
	const values = { ...core.defaults(), radius: 61, exposure: 2.5, breed: true, unlocked: ['fade'] };
	const saved = core.savePreset({}, 'Dusk', values);
	assertEquals(['breed' in saved.Dusk, 'unlocked' in saved.Dusk], [false, false]);
	assertEquals(core.presetValues('Dusk', saved, { ...core.defaults(), breed: false, unlocked: ['searchBudget'] }),
		{ ...values, breed: false, unlocked: ['searchBudget'] });
	const again = core.savePreset(saved, 'Dusk', { ...values, radius: 33 });
	assertEquals(again.Dusk.radius, 33);
	assertEquals(Object.keys(again), ['Dusk']);
});

Deno.test('presets: a preset applies in the running model, whatever model it was saved in', () => {
	const current = { ...core.defaults(), model: 'classic' };
	assertEquals(core.presetValues('Default', {}, current).model, 'classic');
	assertEquals(core.presetValues('Old', { Old: { radius: 52, model: 'e=m*a' } }, current).model, 'classic');
});

Deno.test('presets: a blank name or a built-in name is refused', () => {
	for (const name of ['', 'Default']) assertEquals(core.savePreset({}, name, core.defaults()), null);
	assert(core.savePreset({}, 'Default 2', core.defaults()));
});

Deno.test('presets: a saved preset deletes; a built-in one, or an unknown name, is refused', () => {
	const saved = core.savePreset(core.savePreset({}, 'Dusk', core.defaults()), 'Dawn', core.defaults());
	assertEquals(Object.keys(core.deletePreset(saved, 'Dusk')), ['Dawn']);
	for (const name of ['Default', 'Noon']) assertEquals(core.deletePreset(saved, name), null);
});

Deno.test('presets: a name that is also an object property saves and applies like any other', () => {
	const saved = core.savePreset({}, 'toString', { ...core.defaults(), radius: 47 });
	assert(saved);
	assertEquals(core.presetValues('toString', saved, core.defaults()).radius, 47);
});

Deno.test('presets: a preset saved under settings since renamed or removed keeps only today\'s', () => {
	const v = core.presetValues('Old', { Old: { radius: 52, hueMutation: 9, plantSeeds: 2 } }, core.defaults());
	assertEquals([v.radius, v.animalHueMutation], [52, core.defaults().animalHueMutation]);
	assertEquals(['hueMutation' in v, 'plantSeeds' in v], [false, false]);
});
