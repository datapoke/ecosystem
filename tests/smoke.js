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
	const page = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.result.value;
	// A choice setting opens its menu and picks; any other takes the value and a change event.
	const set = (key, value) => page(`(() => {
		const i = document.getElementById('${key}');
		if (i.tagName === 'BUTTON') {
			i.click();
			return document.querySelector('#${key}Menu [data-name="${value}"]').click();
		}
		i.value = '${value}';
		i.dispatchEvent(new Event('change'));
	})()`);
	const readout = () => page(`document.getElementById('readout').textContent`);
	const tick = (key) => page(`(() => { const i = document.getElementById('${key}'); i.checked = !i.checked; i.dispatchEvent(new Event('change')); })()`);
	const stored = (key = 'ecosystem.breeding.e=m*a') => page(`localStorage.getItem('${key}')`);
	const value = (id) => page(`document.getElementById('${id}').value`);
	const check = (ok, message) => {
		if (!ok) throw new Error(message);
		console.log(`ok  ${message}`);
	};

	await send('Runtime.enable');
	await send('Page.navigate', { url: PAGE });
	await sleep(4000);
	// A breeding state saved under another gene list, with a run too short to pass for one this test records.
	await page(`localStorage.setItem('ecosystem.breeding.e=m*a', JSON.stringify({ breed: false, live: null,
		breeder: { pool: [{ genome: { animalBite: 91 }, runs: [{ frames: 400, pinned: 0 }], score: 400 }], runs: 1, best: 400 } }))`);
	await send('Page.reload');
	await sleep(4000);
	check(await page(`document.getElementById('overlay').hidden`), 'no error overlay, even with a breeding state saved under another gene list');
	check(await page(`(() => { const b = JSON.parse(localStorage.getItem('ecosystem.breeding.e=m*a'));
		return b === null || (Array.isArray(b.genes) && !b.breeder.pool.some((e) => 'animalBite' in e.genome)); })()`), 'the stale breeding state is discarded');
	check(/Cycles: [1-9]/.test(await readout()), `frames run: ${JSON.stringify(await readout())}`);
	check(/FPS: [1-9]/.test(await readout()), `the readout shows frames per second: ${JSON.stringify(await readout())}`);
	const snapshotFrame = () => page(`new Promise((done) => {
		const r = indexedDB.open('ecosystem');
		r.onsuccess = () => {
			if (!r.result.objectStoreNames.contains('snapshots')) return done(null);
			const g = r.result.transaction('snapshots').objectStore('snapshots').get('e=m*a');
			g.onsuccess = () => done(g.result?.frame ?? null);
		};
	})`);
	let frameSaved = null;
	for (let k = 0; k < 140 && !frameSaved; k++) await sleep(1000), frameSaved = await snapshotFrame();
	check(frameSaved > 0, `the simulation is saved a minute into a run: frame ${frameSaved}`);
	await send('Page.reload');
	let resumed = NaN;
	for (let k = 0; k < 20 && Number.isNaN(resumed); k++) await sleep(500), resumed = Number((await readout()).match(/Cycles: (\d+)/)?.[1]);
	check(resumed >= frameSaved, `a reload resumes the saved simulation: saved at frame ${frameSaved}, now at ${resumed}`);
	await page(`document.getElementById('ecosystem').click()`);
	check(await page(`document.getElementById('panel').classList.contains('open')`), 'a click opens the panel');
	await set('predatorCap', 7);
	await sleep(1500);
	check(/Predators: [1-7]\b/.test(await readout()), `a capacity change restarts the run: ${JSON.stringify(await readout())}`);
	const count = async (label) => Number((await readout()).match(new RegExp(`${label}: (\\d+)`))?.[1]);
	const cycles = await count('Cycles');
	await set('foodHueOffset', 180);
	await sleep(300);
	check(await value('foodHueOffset') === '180' && await count('Cycles') >= cycles, 'choosing food hue offset 180 keeps the run going');
	await set('hueShift', 90);
	check(await page(`document.getElementById('hueShift').type`) === 'range' && await value('hueShift') === '90', 'the hue shift is a dial');
	await sleep(4000);
	check(await count('Animals') > 0, `animals still eat at food hue offset 180: ${JSON.stringify(await readout())}`);
	await set('spiral', 100);
	check(await page(`document.getElementById('spiral').type`) === 'range' && await value('spiral') === '100', 'roaming slides to all spiral');
	// Each model keeps its own settings, run and breeding.
	const shown = (id) => page(`document.getElementById('${id}').checkVisibility()`);
	check(await shown('animalThrust') && !(await shown('animalSpeed')), 'e=m*a shows its own settings and hides classic\'s');
	await set('radius', 77);
	await set('model', 'classic');
	await sleep(2000);
	check(await shown('animalSpeed') && !(await shown('animalThrust')), 'classic shows its own settings and hides e=m*a\'s');
	check(await value('radius') === '128', `classic starts from its own settings: radius ${await value('radius')}`);
	await set('animalSpeed', 1.1);
	await set('model', 'e=m*a');
	await sleep(2000);
	check(await value('model') === 'e=m*a' && await value('radius') === '77', `e=m*a resumes with its own settings: radius ${await value('radius')}`);
	await set('model', 'classic');
	await sleep(2000);
	check(await value('animalSpeed') === '1.1', `classic resumes with its own settings: speed ${await value('animalSpeed')}`);
	check(await stored('ecosystem.breeding.classic') !== null && await stored() !== null, 'each model saves its own breeding state');
	await send('Page.reload');
	await sleep(3000);
	check(await value('model') === 'classic', 'a reload reopens the model last used');
	await set('model', 'e=m*a');
	await sleep(2000);
	await page(`document.getElementById('reset').click()`);
	check(await value('model') === 'e=m*a', 'reset keeps the running model');
	check(await value('predatorCap') === '100000', 'reset restores the default capacity');
	check(await value('foodHueOffset') === '120' && await value('spiral') === '0', 'reset restores food hue offset 120 and wander roaming');
	await tick('hdr');
	check(!(await page(`document.getElementById('hdr').checked`)), 'HDR switches off');
	await tick('hdr');
	const numbers = () => page(`Object.fromEntries([...document.querySelectorAll('#settings input[type=number]')].map((i) => [i.id, Number(i.value)]))`);
	const locked = (id) => page(`document.getElementById('${id}Lock').ariaPressed === 'true'`);
	check(await locked('radius') && await locked('startSize') && await locked('animalBiteShare') && await locked('plantSpread')
		&& !(await locked('predatorBiteShare')) && !(await page(`!!document.getElementById('breedLock')`)),
		'only the bred predator settings start unlocked, and the breed flag has no lock');
	await page(`document.getElementById('plantMaxAgeLock').click()`);
	check(!(await locked('plantMaxAge')), 'a lock toggles');
	// A real mouse: the max-age locks of plants, animals and predators share a row.
	const centre = (id) => page(`(() => {
		const r = document.getElementById('${id}').getBoundingClientRect();
		return [r.left + r.width / 2, r.top + r.height / 2];
	})()`);
	const mouse = (type, [x, y], buttons) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
	const drag = async (ids) => {
		// Scrolling to one lock can move another, so every lock is measured after it.
		await page(`document.getElementById('${ids[0]}Lock').scrollIntoView({ block: 'center' })`);
		await sleep(300);
		const points = [];
		for (const id of ids) points.push(await centre(`${id}Lock`));
		await mouse('mousePressed', points[0], 1);
		for (const point of points.slice(1)) await mouse('mouseMoved', point, 1);
		await mouse('mouseReleased', points.at(-1), 0);
	};
	const ages = ['plantMaxAge', 'animalMaxAge', 'predatorMaxAge'];
	const wasOpen = await page(`document.getElementById('panel').classList.contains('open')`);
	await page(`document.getElementById('panel').classList.add('open')`);
	const states = async () => JSON.stringify(await Promise.all(ages.map(locked)));
	// Plants and predators start unlocked, animals locked; the checks end the same way.
	await drag(ages);
	check(await states() === '[true,true,true]', 'a drag from an unlocked lock locks every lock it crosses');
	await drag(ages.toReversed());
	check(await states() === '[false,false,false]', 'a drag from a locked lock unlocks every lock it crosses');
	await drag(['animalMaxAge']);
	check(await states() === '[false,true,false]', 'a click toggles one lock once');
	await page(`document.getElementById('panel').classList.toggle('open', ${wasOpen})`);
	check(!(await page(`document.getElementById('breed').checked`)), 'breeding starts off');
	await tick('breed');
	// Two short-lived animals end the run soon.
	await set('animalMaxAge', 200);
	const before = await numbers();
	await set('animalCap', 2);
	let v = await numbers();
	const bred = () => Object.keys(before).some((id) => id !== 'animalCap' && v[id] !== before[id]);
	for (let k = 0; k < 90 && !bred(); k++) await sleep(500), v = await numbers();
	check(bred() && /Run: \d+/.test(await readout()), `breeding applies a bred genome when a run ends: ${JSON.stringify(await readout())}`);
	check(v.animalMaxAge === before.animalMaxAge && v.radius === before.radius, `breeding leaves locked settings alone: ${JSON.stringify(v)}`);
	check(['animal', 'predator'].every((p) => v[`${p}StartShare`] + v[`${p}BiteShare`] < v[`${p}ReproShare`]),
		`a bred run keeps start + bite < repro, as shares: ${JSON.stringify(v)}`);
	for (const [id, cap] of [['plantCap', 10000], ['animalCap', 5500], ['predatorCap', 2200]]) await set(id, cap);
	for (let k = 0; k < 120 && JSON.parse(await stored())?.live == null; k++) await sleep(500);
	await send('Page.reload');
	await sleep(3000);
	const saved = JSON.parse(await stored());
	check(saved.live === null && saved.breeder.pool.some((e) => e.runs.some((r) => r.frames >= 500)),
		'a reload records the live run');
	check(await page(`document.getElementById('breed').checked`) && /Run: \d+/.test(await readout()), 'breeding survives a reload');
	check(await locked('animalMaxAge'), 'locks survive a reload');
	await page(`window.confirm = () => true; document.getElementById('resetBreeding').click()`);
	const wiped = JSON.parse(await stored());
	check(wiped.breeder.pool.length === 0 && wiped.breeder.runs === 0 && wiped.breeder.best === 0 && wiped.breed
		&& !wiped.unlocked.includes('animalMaxAge') && await page(`document.getElementById('breed').checked`),
		`reset breeding empties the record and keeps the breed flag and locks: ${JSON.stringify(wiped).slice(0, 200)}`);
	await page(`document.getElementById('reset').click()`);
	check(await stored() === null && !(await page(`document.getElementById('breed').checked`)), 'reset clears breeding and turns it off');
	check(await locked('plantMaxAge') && !(await locked('predatorMaxAge')), 'reset restores the default locks');
	await tick('breed');
	const kept = await numbers();
	await page(`document.getElementById('restart').click()`);
	const spawned = await numbers();
	check(Object.keys(kept).some((id) => spawned[id] !== kept[id]), 'restart while breeding starts a new genome');
	await tick('breed');
	const options = () => page(`[...document.querySelectorAll('#presetMenu [data-name]')].map((b) => b.dataset.name)`);
	const choose = (name, chooser = 'preset') => page(`(() => {
		document.getElementById('${chooser}').click();
		document.querySelector('#${chooser}Menu [data-name="${name}"]').click();
	})()`);
	const click = (id) => page(`document.getElementById('${id}').click()`);
	// The look's menu opens directly under its button, and stays there.
	await click('look');
	const under = () => page(`(() => {
		const [b, m] = ['look', 'lookMenu'].map((id) => document.getElementById(id).getBoundingClientRect());
		return Math.abs(m.left - b.left) < 1 && m.top >= b.bottom && m.top - b.bottom < 6;
	})()`);
	check(await under(), 'the look preset menu opens under its button');
	await sleep(1000);
	check(await under() && !(await page(`document.getElementById('lookMenu').hidden`)), 'the look preset menu stays under its button');
	await page(`document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
	check(await page(`document.getElementById('lookMenu').hidden`), 'a click elsewhere closes the look preset menu');
	await set('radius', 61);
	await choose('Default');
	check(await value('radius') === '128' && await value('presetName') === 'Default' && await page(`document.getElementById('presetMenu').hidden`),
		'choosing a built-in preset applies it, names it and closes the menu');
	await set('radius', 77);
	await set('predatorMaxAge', 157);
	await page(`document.getElementById('presetName').value = 'Smoke test'`);
	await click('presetSave');
	await send('Page.reload');
	await sleep(3000);
	check((await options()).includes('Smoke test'), 'a saved preset survives a reload');
	await choose('Smoke test');
	check(await value('radius') === '77' && await value('predatorMaxAge') === '157', 'a saved preset applies every setting it saved');
	// The radius is locked by default and the predators' max age unlocked.
	await set('radius', 61);
	await set('predatorMaxAge', 158);
	await page(`document.getElementById('presetLocked').click()`);
	await choose('Smoke test');
	check(await value('radius') === '61' && await value('predatorMaxAge') === '157', 'unticked, a preset leaves locked settings alone');
	await click('radiusLock');
	await choose('Smoke test');
	check(await value('radius') === '77' && !(await locked('radius')), 'unticked, a preset keeps the current locks');
	await page(`document.getElementById('presetLocked').click()`);
	await choose('Smoke test');
	check(await locked('radius'), 'ticked, a preset sets the locks it saved');
	await click('presetDelete');
	check(!(await options()).includes('Smoke test') && !(await stored('ecosystem.presets.e=m*a')).includes('Smoke test'), 'a saved preset deletes');
	await page(`document.getElementById('presetName').value = 'Default'`);
	await click('presetDelete');
	check((await options()).includes('Default'), 'a built-in preset cannot be deleted');
	// On a phone the open panel leaves a strip of the simulation to tap it shut.
	await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
	await sleep(500);
	await page(`document.getElementById('panel').classList.add('open')`);
	const edge = () => page(`document.getElementById('panel').getBoundingClientRect().right`);
	check(390 - await edge() >= 44, `the panel leaves a tap target beside it on a phone: its right edge at ${await edge()} of 390`);
	await mouse('mousePressed', [380, 420], 1);
	await mouse('mouseReleased', [380, 420], 0);
	check(!(await page(`document.getElementById('panel').classList.contains('open')`)), 'a tap beside the panel closes it on a phone');
	await page(`document.getElementById('panel').classList.add('open')`);
	const [x, y] = await centre('close');
	check(await page(`(() => {
		const [p, c] = ['panel', 'close'].map((id) => document.getElementById(id).getBoundingClientRect());
		return p.right - c.right < 16 && c.top - p.top < 16 && c.width >= 32 && c.height >= 32;
	})()`), 'the close button sits in the panel\'s top-right corner, big enough to tap');
	await mouse('mousePressed', [x, y], 1);
	await mouse('mouseReleased', [x, y], 0);
	check(!(await page(`document.getElementById('panel').classList.contains('open')`)), 'the close button closes the panel');
	await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
	await send('Page.reload');
	await sleep(3000);
	await page(`document.getElementById('reset').click()`);
	check(await page(`['plantCap', 'animalCap', 'predatorCap'].map((id) => document.getElementById(id).value).join()`) === '20000,20000,20000',
		'on a touch screen, reset starts 20,000 of each species');
	await send('Emulation.setTouchEmulationEnabled', { enabled: false });
	await send('Emulation.clearDeviceMetricsOverride');
	check(errors.length === 0, `no exceptions ${errors.join('\n')}`);
	const shot = await send('Page.captureScreenshot', { format: 'png' });
	const out = await Deno.makeTempFile({ suffix: '.png' });
	await Deno.writeFile(out, Uint8Array.from(atob(shot.result.data), (c) => c.charCodeAt(0)));
	console.log(`screenshot ${out}`);
	ws.close();
} finally {
	chrome.kill();
}
