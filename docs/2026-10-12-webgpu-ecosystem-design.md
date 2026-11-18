# The ecosystem runs on WebGPU, so tens of thousands of creatures paint into an HDR trail buffer

**Date:** 2026-10-12<br>
**Project:** `docker-images/ecosystem/ecosystem.html`, a single-page predator–prey simulation.<br>
**Status:** Design approved by Chris section by section on 2026-10-12, and the written spec approved ("go"). Amended during planning, when a scratch build met WebGPU and ran under test:

- **One `Org` struct and one buffer for all three species,** with the atomics in a separate `locks` buffer. A vertex shader cannot bind a struct holding atomics, and a stage gets 8 storage buffers.
- **Mating claims the lower slot first.** When each partner claimed itself first, two plants that picked each other both failed.
- **A search budget, as a setting** (Chris, 2026-10-12). Dense clumps had grown a frame's search cost to about 16 ms.
- **Default capacities of 3,000 / 1,500 / 500** (Chris). Stroke width stays the creature's size: Chris declined a line-width setting.
- **Colour modes are named *hunger* and *solid*.** Additive blending scales by alpha.
- **The Params uniform is written every frame,** because it carries the frame number.

Amended again during review (/simplify and /code-review, 2026-10-12):

- **Commit writes back the committed counts,** so the birth and death lists need no per-entry flag.
- **Each shader entry point declares exactly the bindings it uses,** and its bind group is read from that source.
- **Fade is a draw inside the paint pass.**
- **A rewrap pass** brings organisms back inside a world that shrank.
- **Hard bounds:**
  - capacities are capped so all three fit one storage binding;
  - the canvas stays within the texture limit;
  - the world is at least 1 px.
- **Searches walk distinct cells on narrow grids.**
- **Seeded ages are staggered across the retarget interval.**
- **Start size restarts the run.**

**Defaults retuned by Chris on 2026-10-12, in several rounds, from his own runs.** `SETTINGS` in `ecosystem.html` holds the current values; the settings table below shows the originals.

**A turn-limited hunter eats within its turning radius,** `speed / (2 sin(turn / 2))`, because food inside that circle can otherwise only be orbited.

The directory is not a git repository, so the spec is saved, not committed.

## What Chris asked

After eight ideas for making the picture more interesting: "add settings for all of those.. what can we do to increase performance? can we use webgl and offload computation to shaders?" Then: "oh and a button to reset all settings to defaults."

He then chose:

- **Scale B:** tens of thousands of creatures or more, with the simulation on WebGPU compute, over keeping today's scale on a JavaScript simulation.
- **Rules A:** every rule local (food, animal and predator mates, plant mates), with the sensing radius as a setting.
- **Use A:** mostly watched live at screen resolution. No high-resolution export and no seed.
- **Approach 1:** every organism an agent, plants included, over plants as a field.

The eight ideas, each of which becomes a setting:

1. Slow fade instead of never clearing.
2. Additive blending.
3. Device-pixel resolution.
4. Segments from the previous position instead of stamped circles, with width following speed.
5. Marks for kills, starvation deaths and births.
6. A sensing radius.
7. A turn-rate limit instead of snapping to the target.
8. Diet and mutation widths wide enough to watch lineages drift.

## Why

**The current page wastes its time parsing colour strings.** Colours are `hsl(...)` strings, parsed by regex in every hot path:

- `ageColor()` on every draw (`ecosystem.html:441`)
- `areColorsComplementary()` for every food candidate (`:571`)
- `areColorsSimilar()` for every mate candidate, plus two HSL-to-RGB conversions (`:227-240`).

A mature plant below capacity scans every other plant every frame (`:296-313`), up to about 250,000 parse-and-convert pairs per frame.

**Its bookkeeping is also linear or wrong:**

- Food searches scan the whole map (`:355`, `:483`).
- Removing the dead uses `splice` inside `forEach` (`:803`, `:814`, `:828`, `:840`, `:853`). Each removal costs O(n) and skips the next organism for that frame.
- Each meal rescans the food array for its own target (`:826`, `:852`).

**A Canvas2D trail buffer cannot fade to black.** Its channels hold 8 bits, so fading by 2% a frame stalls near 25/255, the point where 2% of the value rounds to zero, and leaves permanent grey ghosts. Additive blending clips dense regions to flat white. A floating-point buffer, tone-mapped on output, fixes both.

**The current design cannot scale.** Searching the whole map costs every creature a scan of every other. At 100,000 creatures that is 10¹⁰ comparisons per frame, so the rules must become local, and local rules are what a GPU spatial grid serves.

## Design

### Units

The page stays one HTML file, with the shaders inline so it still opens from `file://`. It holds four units:

| Unit | Responsibility |
|---|---|
| `Settings` | The table of settings: id, label, group, default, range, and whether a change applies **live** or forces a **restart**. It generates the form and provides `reset()`. |
| `Sim` | GPU buffers and compute pipelines: `restart(capacities, hues)` and `step(params)`. |
| `Renderer` | The `rgba16float` trail texture and the fade, stroke and present passes. |
| `App` | The frame loop, resize handling, the click-to-toggle panel, the DOM readout, and the restart when predators die out. |

`Settings` and `Sim` live in `<script type="module" id="core">` and `export` their symbols, so the tests can import them. `App` starts only when `globalThis.document` exists.

### World and data

**Every world has the area of a 3840 × 2160 screen.** The world takes the window's shape, scaled so that x · w · h = 3840 · 2160 for a window of w × h CSS pixels: each side is multiplied by √x (Chris, 2026-10-17). It is wrapped at every edge as today, and speeds keep today's `screenFactor` scaling (`:647-650`). Changing the resolution changes only the renderer, never the behaviour.

**Hue is an `f32` in degrees, so no colour strings exist.** Animals and predators share one struct and one set of kernels, configured per species by a table: speed, bite, maximum energy, food species, food hue offset, diet widths, and turning sign. Today predators turn the opposite way to animals (`:387` and `:515`), and the turning sign preserves that.

```wgsl
struct Org { pos: vec2f, prev: vec2f, dir: f32, speed: f32, energy: f32, age: f32,
             max_age: f32, size: f32, max_size: f32, hue: f32,
             prey: u32, prey_gen: u32, gen: u32, alive: u32 }
```

**All three species share one `Org` buffer,** in regions: plants first, then animals, then predators. An agent's `max_size` equals its `size`, so a food test compares against `max_size` for either food species. (`target` is a reserved word in WGSL, hence `prey`.)

**Three atomics per slot live in a separate `locks` buffer:**

- `claimed`: a death or a meal, at most one per frame.
- `mated`: the last frame + 1 in which the slot mated.
- `owed`: the partner's share of a mating, applied on its next step. A plant halves; an agent pays one reproduction threshold.

The renderer can then read `orgs` read-only.

**Each species owns a fixed-capacity region and a free-slot stack.** A species' capacity is its carrying capacity. Alive counts are `capacity − free`. They're read back asynchronously into a mapped buffer, one or two frames late, and no new read starts while one is pending.

### One step

Every frame encodes these compute passes:

1. **Grid, per species.** Clear the counts, count creatures per cell with `atomicAdd`, prefix-sum the counts into offsets, then scatter creature indices into cell order. A cell's side equals the sensing radius, which has a floor of 8 px, so every search reads the 3×3 block of cells around the searcher. At the floor, a 3840×2160 world has 129,600 cells per species.
2. **Plants.** Age; die at maximum age; grow by 1% of maximum size per frame, as today (`:286`).
   - A plant at its reproduction threshold searches its block for the first compatible mature partner. Compatible means maximum sizes within the size mutation, and hues within the mate hue tolerance.
   - It claims the pair through `mated`, lower slot first. On success it halves its own size; the partner, flagged through `owed`, applies the halving on its next step.
   - The pair appends four children to the birth list. Nine in ten land near the parent and one in ten anywhere, with today's mutation widths (`:317-335`).
3. **Animals, then predators.** One kernel serves both species and runs once per species. In order:
   - Apply any debit, age, and die of old age or starvation.
   - **Retarget** when `age % 20 == 0`, so ages stagger the searches. Retargeting happens only when the energy deficit is at least one bite, as today. The search finds the nearest live food in the block within the sensing radius whose hue differs from the creature's by the food hue offset ± the diet hue width, and whose size is within the diet size tolerance. A target whose generation no longer matches its slot is dropped.
   - **Steer.** With a target, turn toward it by at most the max turn rate, where 0 snaps straight to it. Without one, curl as today (`:386-391`), with the species' turning sign.
   - **Move, wrap and spend energy**, at today's speed law (`:395-399`).
   - **Eat** when within 1 px of the target: claim it with `atomicExchange(claimed, 1) == 0`, which every death also uses. The winner gains a bite and appends the food's death, with the kill position for the event mark.
   - **Mate** when energy reaches the threshold and age reaches its minimum (⅛ of max age for animals, ⅙ for predators, as today): search the block for a compatible partner, claim the pair through `mated` (lower slot first), and append two children. The partner's share of the energy cost goes into `owed`.
4. **Commit, per species.** First push every death's slot onto the free stack and increment the slot's `gen`. Then pop a slot for each birth, dropping any birth that finds the stack empty. Pushes and pops never share a dispatch.

Random numbers come from a PCG hash of the slot index, the frame number and a per-pass salt.

**A run starts** with 20% of plant capacity and 10% of each consumer's, as today's 100 / 50 / 25 against 500 / 500 / 250, but never fewer than two of a species. A tiny capacity would otherwise start without predators and restart forever. Starting hues sit one food offset apart.

**Search budget.** A search examines at most **Search budget** candidates, 64 by default, starting with its home cell. Plants seed beside their parents, so clumps form, and without a budget a search costs whatever its clump holds. Measured on this Mac at 60,000 / 30,000 / 10,000 creatures, by frame 3,000 a frame took 15.9 ms without the budget and 0.6 ms with it.

### Rendering

**The canvas is sized in device pixels:** the CSS size × `devicePixelRatio` × **Resolution**. The trail texture matches it, and resizing or changing Resolution recreates it, which clears the trails.

Each frame runs three render passes:

1. **Fade.** A full-screen triangle blends with `dst × (1 − fade)`. Fade 0 never clears, 1 clears every frame.
2. **Strokes.** One instanced draw covers every slot of the drawn species, and dead slots collapse in the vertex shader.
   - **Stroke:** *dots* draws a disc of the creature's size at its position. *Segments* draws a round-capped quad from `prev` to `pos`, with width `size × (1 + speed_width × speed)`, and skips any segment longer than half the world, which marks a wrap.
   - **Blend:** *normal* (`src-alpha`, `one-minus-src-alpha`) or *additive* (`src-alpha`, `one`).
   - **Colour:** *hunger* is today's Ecopaint mapping (`:452-458`), *solid* is today's normal mapping (`:459-462`).
   - **Show plants** draws plants as dots.
   - **Marks** are instanced from this frame's birth and death lists, for animals and predators only: a bright flash where one is eaten, a dark ring where one starves, and a dot where one is born. Each type can be switched off. A birth dropped for want of a slot is not marked.
3. **Present.** Tone-map the trail texture to the swap chain with `1 − exp(−exposure × c)`.

**The readout** for cycles and the three populations is a DOM overlay, shown while the panel is open, as today.

### Settings

The panel holds one `<fieldset>` per group and toggles on a canvas click, as today. It has two buttons, **Reset to defaults** and **Restart run**.

- **Live settings** reach the GPU on the next frame. The simulation's Params uniform is written every frame, because it carries the frame number. The renderer's look uniform is written on a change.
- **Typed values are made valid:** a number outside its range clamps to it, a blank or unparsable field keeps the previous value, and a capacity is a whole number.
- **Restart settings** restart the run on `change`, not on `input`.
- **Persistence:** none. A reload starts from the defaults, as today.

| Group | Setting | Default | Applies |
|---|---|---|---|
| Populations | Plant / animal / predator capacity | 3,000 / 1,500 / 500 | restart |
| Behaviour | Sensing radius (px) | 64 | live |
| | Search budget (candidates) | 64 | live |
| | Max turn rate (rad/frame; 0 snaps) | 0 | live |
| Plants | Max age | 500 | live |
| Animals | Max age, move energy, starting energy, bite, max energy, reproduction threshold, speed | 1500, 0.1, 75, 100, 250, 100, 1 | live |
| | Diet size tolerance; diet hue width (°) | 0.25; 18 | live |
| Predators | Max age, move energy, starting energy, bite, max energy, reproduction threshold, speed | 2000, 0.1, 150, 200, 500, 200, 1.5 | live |
| | Diet size tolerance; diet hue width (°) | 0.17; 2 | live |
| Evolution | Start size, min size, max size, size mutation | 5, 1, 20, 0.5 | live |
| | Hue mutation (°); mate hue tolerance (°); food hue offset (°) | 18; 4; 120 | live |
| Rendering | Resolution | 1 | recreates buffers |
| | Fade | 0.02 | live |
| | Stroke; speed → width | segments; 0 | live |
| | Blend; colour; exposure | additive; hunger; 1 | live |
| | Show plants; kill, starvation and birth marks | off; off, off, off | live |

**Five meaning changes from today's form:**

- **Diet tolerances are plain units.** Today the form holds divisors of the mutation widths (`:750-753`), so "Animal Can Eat Color: 1" means 18 ÷ 1. The defaults above are today's effective values.
- **Mate hue tolerance is new.** Today mating compares RGB channels within 18 (`:240`), which at full saturation and 50% lightness is about ±4° of hue.
- **Default Saturation and Default Lightness are deleted.** They feed only the colour strings and that RGB comparison.
- **Complementary Colors is renamed food hue offset.**
- **The Ecopaint checkbox is replaced** by Fade, Show plants and Colour.

### Errors

Every failure fails loud, in a full-page overlay, and nothing falls back to another renderer:

- **No WebGPU:** no `navigator.gpu`, no adapter, or a rejected `requestDevice`. The overlay names the cause and the supported browsers.
- **Shader compile errors:** the `getCompilationInfo()` messages, with line numbers.
- **Validation errors:** each `uncapturederror` from the device.
- **Device lost:** the reason and a reload button.

## Testing

The tests are written first and run in Deno 2.9.7, which runs WebGPU compute on this Mac without a browser. A probe of 1,024 `atomicAdd` invocations on one counter returned 1,024. The harness extracts `<script id="core">` from `ecosystem.html` and imports it. The tests live in `ecosystem/tests/`.

Every test seeds values distinct from the defaults.

| Test | Proves |
|---|---|
| Grid scatter | Every live creature lands in the cell its position names, and the offsets are the prefix sums of the counts. |
| Meal claim | 1,000 eaters targeting one plant produce exactly one winner and one death. |
| Stale target | A target whose slot was freed and reused is dropped. |
| Commit | Births beyond the free slots are dropped, no slot is handed out twice, and alive equals capacity − free after mixed births and deaths. |
| Mate claim | Each creature mates at most once per frame, under contention. |
| Sensing radius | Food at radius + 1 is invisible, and food at radius − 1 is found (radius 37). |
| Turn rate | Heading changes by at most the limit per frame (0.05 rad). |
| Wrap | Distance and steering take the short way across every edge. |
| Fade floor | An `rgba16float` texture faded at 0.02 for 2,000 frames reaches 0. |
| Uniform layout | A shader echoing every uniform field returns the values `Settings` packed. |
| Search budget | Food one cell away is found behind 30 inedible candidates with a budget of 41, but not behind 50; a budget of 260 finds it behind 200. |
| Starting population | Capacities of 4 / 2 / 2 start two of each species. |
| Diet | Food of the wrong hue or the wrong size is not targeted. |
| Paint | A live animal leaves colour; a hidden plant leaves none until Show plants is on. |
| Kill marks | An animal eaten by a predator flashes only when kill marks are on. |
| Census | A population read that a restart overtook is ignored. |
| Normalize | Out-of-range numbers clamp, blanks keep the previous value, capacities are whole. |
| Reset | After every setting is changed, `reset()` restores each default. |
| Apply stage | Changing a restart setting restarts the run, and changing a live setting does not. |

`tests/smoke.js` loads the page in headless Chrome and drives the panel: no error overlay, frames running, a click opening the panel, a capacity change restarting the run, and reset restoring the default. The last check is by eye, in Firefox 147 or later on Apple Silicon.

## Out of scope

- high-resolution export and a seed setting
- persisting settings across reloads
- a WebGL or Canvas2D fallback
- bloom
- global (whole-map) food or mate search.
