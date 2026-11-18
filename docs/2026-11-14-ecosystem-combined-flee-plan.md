# Combined Flee Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An animal flees the combined push of every predator within its fear distance, not only the nearest.

**Architecture:** The threat moves out of `focus` into a new `Org.flee` direction, set once per retarget and held for the interval (Task 1). The threat search then sums a push from every predator it accepts, and the direction follows the sum (Task 2).

**Tech Stack:** One-file WebGPU page (`ecosystem.html`, WGSL in template strings), Deno tests on a real GPU device.

**Spec:** `docs/2026-11-14-ecosystem-combined-flee-design.md`

## Global Constraints

- Run the tests from `ecosystem/`: `deno test --allow-read tests/`, then `deno lint tests/`. The baseline is 97 passed, 0 failed.
- The directory is not a git repository: there are no commit steps. Back up `ecosystem.html` and `tests/life.test.js` to the scratchpad before the first edit.
- Test values differ from every default: the fear distance in tests is 30, never the default 64.
- Push weight is `(fear − d) / fear`. A predator counts only when that weight is positive, so one at exactly the fear distance is ignored. *(Plan's call: a zero-weight predator would otherwise make the animal flee along its own heading.)*
- `flee` is a unit `vec2f`; zero means not fleeing. A zero-initialised `Org` is therefore calm, so `BLANK_ORG` and `agent_child` need no change.
- No migrator: the layout change already makes `resumable` refuse an older save.
- Inline comments: one line, 80 columns, describing what the code is.

## Review Focus

1. **The nearest-hit limit drops farther predators.** `search` shrinks `best_d` on each hit, so a sum taken inside that branch only counts predators read in order of falling distance. The threat sum must use the fixed limit `min(fear, radius)`. Pinned in Task 2 by the 24-animal test, which a gated sum fails with near certainty.
2. **The pushes cancel.** Two equal predators on opposite sides leave a zero sum. The animal keeps its current heading plus the veer. Pinned in Task 2.
3. **A predator that dies mid-interval.** The animal keeps fleeing until the next retarget; the spec accepts this. Pinned in Task 1 by the hold test, which has no predator at all.
4. **A newborn.** A child must start calm. Pinned in Task 1 by an assertion in the mating test.
5. **A resumed run.** `resume` forgets `focus` but must keep `flee`, a direction with no slot. `tests/persist.test.js` compares every field except the foci, so it covers this once the field exists.

---

### Task 1: The threat moves from `focus` to `flee`

Behaviour stays nearest-only; only where the threat lives changes.

**Files:**
- Modify: `ecosystem.html` — `ORG` layout (`:140-145`), the retarget and steering block in the consumer `main` (`:969-1027`)
- Test: `tests/life.test.js`

**Interfaces:**
- Produces: `ORG` member `['flee', 'vec2f']`, placed after `['prev', 'vec2f']`. An animal flees exactly when `any(o.flee != vec2f(0.0))`. Tests read the heading as `Math.atan2(flee[1], flee[0])`; add a helper `heading = ([x, y]) => Math.atan2(y, x)` beside `offAway`, and a constant `CALM = [0, 0]` for assertions.

- [ ] **Step 1: Write the failing tests**

Rewrite the existing assertions and add one new test:

```js
// 'fear: an animal flees a predator that could eat it before it chases food'
assertEquals(orgs[40].focus, NONE);
assert(offAway(heading(orgs[40].flee)) <= core.FLEE_JINK + 1e-4, `${orgs[40].flee}`);
assertAlmostEquals(orgs[40].dir, heading(orgs[40].flee), 1e-5);

// 'fear: a predator beyond the fear distance … is ignored': each of the four lines asserts
assertEquals((await fear(30, [135, 100]))[0][40].flee, CALM);

// 'partner: a predator is fled before a partner is followed'
assertEquals(scared.focus, NONE);
assertAlmostEquals(Math.hypot(...scared.flee), 1, 1e-5);

// 'mate: … bear young by their own mutations': inside the loop over young
assertEquals(y.flee, CALM);

Deno.test('fear: between retargets an animal holds its flee heading at top speed', async () => {
	// Mid-interval (age 5), fed, no predator anywhere: only the held direction moves it.
	const [x, y] = await pace([], [], { age: 5, flee: [Math.cos(2), Math.sin(2)] });
	assertAlmostEquals(Math.atan2(y - 100, x - 100), 2, 1e-4);
	assertAlmostEquals(Math.hypot(x - 100, y - 100), 2, 1e-4);
});
```

`pace` gains a third parameter, `own = {}`, spread into the fed animal.

- [ ] **Step 2: Run the tests and see them fail**

Run: `deno test --allow-read tests/life.test.js`
Expected: FAIL. `flee` is `undefined` on every read org, and the hold test moves less than 2 px, because the animal roams.

- [ ] **Step 3: Implement**

- At retarget: set `o.flee = vec2f(0.0)`. When `sp.fear > 0` and `search(SEARCH_THREAT, …)` finds a predator, set `o.flee` to the unit vector of the heading away from it plus the veer. The veer is today's formula, moved from the steering block into the retarget block. Search for food or a partner only when the animal is not fleeing and not `tired`.
- `fleeing` reads from `o.flee`. Steering runs when `(fleeing || o.focus != NONE) && !stalking`, and a fleeing animal wants `atan2(o.flee.y, o.flee.x)`.

- [ ] **Step 4: Run the whole suite and see it pass**

Run: `deno test --allow-read tests/ && deno lint tests/`
Expected: PASS, 98 passed, 0 failed, and no lint findings.

---

### Task 2: The threat search sums every predator's push

**Files:**
- Modify: `ecosystem.html` — `search` (`:824-879`) and the retarget block from Task 1
- Test: `tests/life.test.js`

**Interfaces:**
- Consumes: `Org.flee` from Task 1.
- Produces: `var<private> threat_push: vec2f;`. `search` zeroes it on entry, and in `SEARCH_THREAT` mode adds `-normalize(delta) * (fear - d) / fear` for each accepted predator with `d < min(fear, radius)`, using that fixed limit rather than the shrinking `best_d`. The return value still means "a threat was found". *(Plan's call: a private var spares the three other `search` callers a dummy out-parameter.)*

- [ ] **Step 1: Write the failing tests**

```js
// Predators around an animal at [x, y]: one 10 px east, two 12 px to the south-west.
const flanked = (x, y) => [
	animal([x + 10, y], { hue: 230 }),
	...Array.from({ length: 2 }, () => animal([x - 12 * Math.SQRT1_2, y + 12 * Math.SQRT1_2], { hue: 230 })),
];
// Angle between headings a and b.
const apart = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

Deno.test('fear: an animal flees the combined push of every predator within its fear distance', async () => {
	// 24 copies, so a sum that drops farther predators read after the nearest fails.
	const animals = [];
	const predators = [];
	for (let k = 0; k < 24; k++) {
		const [x, y] = [30 + (k % 6) * 60, 30 + Math.floor(k / 6) * 60];
		animals.push(animal([x, y]));
		predators.push(...flanked(x, y));
	}
	const sim = await simWith(core, device, { ...SETTINGS, predatorCap: 72, animalFear: 30, ...SNAP }, [[], animals, predators]);
	await run(device, sim, ['grid', 'animals']);
	// Weights 2/3 east and 0.6 twice south-west: the push points 102° from fleeing the nearest.
	const want = Math.atan2(-1.2 * Math.SQRT1_2, -2 / 3 + 1.2 * Math.SQRT1_2);
	const off = (await readOrgs(core, device, sim)).slice(40, 64).map((o) => apart(heading(o.flee), want));
	assert(off.every((a) => a <= core.FLEE_JINK + 1e-4), JSON.stringify(off));
});

Deno.test('fear: pushes that cancel leave the animal on its own heading, veered', async () => {
	const [orgs] = await fear(30, [110, 100], {}, [], { dir: Math.PI / 2 }, [animal([90, 100], { hue: 230 })]);
	assert(apart(heading(orgs[40].flee), Math.PI / 2) <= core.FLEE_JINK + 1e-4, `${orgs[40].flee}`);
});

Deno.test('fear: a predator at exactly the fear distance pushes nothing', async () => {
	assertEquals((await fear(30, [130, 100]))[0][40].flee, CALM);
});
```

`fear` gains two parameters: `own = {}`, spread into the animal, and `more = []`, extra predators appended after the first.

- [ ] **Step 2: Run the tests and see them fail**

Run: `deno test --allow-read tests/life.test.js`
Expected: FAIL on all three. The combined test reads offsets near 1.78 rad, because the animal flees the nearest predator. The cancel test flees east or west. The boundary test flees, because today's limit is `d <= fear`.

- [ ] **Step 3: Implement**

At retarget, when the search finds a threat, `o.flee` takes the heading `atan2(threat_push.y, threat_push.x)` plus the veer, as a unit vector. When `length(threat_push) < 1e-6`, it takes `o.dir` plus the veer instead. Update the comment above `search` to say that a threat search returns the nearest threat and sums the push of all of them.

- [ ] **Step 4: Run the whole suite and see it pass**

Run: `deno test --allow-read tests/ && deno lint tests/`
Expected: PASS, 101 passed, 0 failed, and no lint findings.
