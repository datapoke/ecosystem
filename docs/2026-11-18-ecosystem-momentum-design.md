# Consumers move with momentum, and their energy scales with their mass

**Date:** 2026-11-18<br>
**Project:** `docker-images/ecosystem/ecosystem.html`<br>
**Size:** a project.<br>
**Status:** Chris chose the model and approach A on 2026-11-18 and approved this design ("go"). Amended during implementation and review:

- **Drag is implicit** (`v ← (v + f / m) / (1 + c / m)`), and the steering force is `m (v* − v) + c v*` to match. Explicit drag diverges once drag ÷ mass passes 2, which a size-0.1 consumer reaches.
- **Default drag is 0.3**, with thrust 0.126 / 0.15 and work cost 0.94 / 0.6, so a size-1 animal at half energy reaches 95% of top speed within 19 frames.
- **Default predator thrust is 0.2** (top speed 0.67 against the animals' 0.42), Chris, 2026-11-18. At 0.15, with no speed roll, a predator closed on fleeing prey at 0.16 px a frame, gave up at its 120-frame chase limit, and the predators died out.
- **The closing speed is also capped at the distance,** so a light, strong hunter never steps past its target in one frame.
- **Work uses the mean of the speeds before and after the step,** so a stop made in one frame still costs energy.
- **A hunter eats within 1 px of where its target is heading** (its position plus its velocity), the point it steers at.
- **Energy shares have a floor of 0.01** in the panel.
- **The reproduction share is capped at its breeding bound (0.95),** not 0.99.
- **Saved settings and presets keep only today's ids;** the older renaming migrator is gone, per the no-compat rule.

## Intent

Animals and predators turn on a fixed turning radius and move at a speed rolled at birth. Under the 2026-11-15 defaults, their trails curl into loops and squiggles: `wander` turns sharper than the turning radius allows, females circle the males they follow, and a hunter needs a special reach rule to eat food inside its turning circle.

Chris wants movement to be physical. A consumer has mass and momentum, and it changes its velocity by applying force, so acceleration and turning follow from force over mass. Mass is not size: it scales with stored energy, on top of a lean mass that comes from size. The cost of moving follows from the force applied, and energy capacity follows from the body.

## Goals

- Each consumer carries a velocity and changes it only by a bounded force, so heavier consumers accelerate, brake and turn more slowly.
- Mass = lean mass + stored energy × a fat factor, so a well-fed consumer is heavier than a starving one of the same size.
- Max energy scales with lean mass; bite, starting energy and reproduction threshold are shares of max energy.
- Moving costs energy in proportion to the work done; existing costs energy in proportion to mass.
- Evolution gets a real trade-off in size: a big body stores more and eats bigger meals, but is heavier to move and to keep.

## Non-goals

- Plants are unchanged.
- No collisions between organisms.
- No pursuit lead: a hunter steers at its prey's position, as today.
- Thrust, drag and the cost settings are per species, not per individual. Size remains the only heritable body trait.

## Anti-goals

- No migration, alias or shim for saved runs, presets or breeding pools. A setting whose meaning changes gets a new id, so an old saved value is dropped, never misread.
- No special-case steering that bypasses the force limit. Every movement — hunting, partnering, fleeing, both roam modes — goes through the same force-limited update.

## Constraints

- `Org` stays 80 bytes: `vel: vec2f` replaces `dir: f32` and `speed: f32`. The layout still changes, so `resumable` refuses runs saved before this change, as it did for `flee`.
- One frame is one time step (dt = 1); all quantities are per frame.
- The world-size scaling `screen_factor`, which today multiplies speed, multiplies thrust instead, so top speed scales with the world as before.
- The search, grid, fear and breeding mechanisms are unchanged except where named below.
- **A breeding state saved before this change is discarded on load,** and its stored copy deleted, so breeding starts fresh. Its scores came from runs under the old movement and would otherwise steer breeding for many runs. *(Chris, 2026-11-18.)*

## Approaches

1. **A velocity vector with a steering force** (chosen). Each frame a consumer works out the velocity it wants and applies the force that closes the gap, capped at its thrust; drag acts; velocity changes by force over mass. Momentum is literal: heavy consumers overshoot, skid wide and coast. Arrival braking replaces the reach rule, and no roam mode can turn sharper than the physics allows. The cost: every steering behaviour is rewritten as a desired velocity, and most movement tests with it.
2. **Heading and speed, with mass-limited changes.** Speed changes by at most thrust over mass per frame, and heading turns by at most the sideways acceleration over speed. A smaller change, but a consumer still points where it goes, so it cannot skid or coast, and the orbit problem and the reach rule stay. Rejected: Chris asked for momentum instead of speed.

## Mass and energy

For a consumer of size `z` and energy `E`:

| Quantity | Definition | Setting |
|---|---|---|
| Lean mass | `L = z²` | — *(Claude's call: the world is 2D and size is drawn as a width; `z³` would span 8,000× across the size limits, `z²` spans 400×.)* |
| Max energy | `M = capacity × L` | Capacity per lean mass |
| Mass | `m = L × (1 + (full − 1) × E / M)` | Full mass (× lean) |
| Bite | `bite_share × M` | Bite (share of max energy) |
| Starting energy | `start_share × M` of the newborn's own `M` | Starting energy (share) |
| Reproduction threshold | `repro_share × M`; each parent pays it, as today | Reproduction threshold (share) |
| Fed | `M − E < bite` | — |

"Full mass" is the mass of a full consumer as a multiple of its lean mass; at 2, a full consumer weighs twice a starving one. *(Claude's call: one dimensionless knob instead of a raw fat factor, which would need retuning whenever capacity changes.)*

The defaults reproduce today's numbers for a consumer of size 1, where `L = 1`:

| Setting | Animals | Predators |
|---|---|---|
| Capacity per lean mass | 500 | 730 |
| Bite (share) | 0.28 | 0.34 |
| Starting energy (share) | 0.17 | 0.11 |
| Reproduction threshold (share) | 0.54 | 0.47 |
| Full mass (× lean) | 2 | 2 |

Breeding keeps `start + bite < repro < 1` for each consumer, in shares, in place of today's `start + bite < repro < max energy`.

## Motion

Per consumer per frame, with thrust `F` (scaled by `screen_factor`), drag coefficient `c` and mass `m`:

1. **Desired velocity `v*`.** Set by the behaviour (below).
2. **Steering force.** `f = m (v* − v) + c v*`, the force that would reach `v*` this frame against drag, clamped to length `F`.
3. **Velocity.** `v ← (v + f / m) / (1 + c / m)`, with drag taken implicitly. Top speed is `F / c`; mass decides how quickly a consumer gets there and how quickly it can change direction.
4. **Position.** `pos ← pos + v`, wrapped, as today.
5. **Energy.** `E ← E − work_cost × |f| × v̄ / s² − rest_cost × m`, where `v̄` is the mean of the speeds before and after the step and `s` is `screen_factor`.

The work term charges for accelerating, braking, turning and holding speed against drag alike, since each needs force while moving. *(Claude's call: physical work `f · v` goes negative while braking, and Chris asked that braking cost energy.)* Dividing by `s²` keeps the energy budget independent of world size, as today's flat move energy is: thrust and speed both scale with `s`. *(Claude's call, from the builder check: the page always runs at `s` = 2, the tests at 1.)*

Drag is external, so it is not part of the force limit: only the steering force `f` is clamped to `F`. Braking from speed therefore slows a consumer by up to `(F + c|v|) / m` in a frame.

### Desired velocity by behaviour

Every behaviour sets `v*`; none sets velocity or heading directly.

| Behaviour | `v*` |
|---|---|
| Hunting food or heading for a partner | The target's velocity plus, toward the target, the **arrival speed** `min(cruise, √(2 a d), d)`, where `d` is the distance and `a = F / m`. A consumer brakes in time to meet its target instead of orbiting it. For a plant the target's velocity is zero, so the consumer comes to rest on it; for fleeing prey the predator closes the gap rather than settling at the distance where braking from the prey's speed would start. *(Claude's call, from the builder check: braking toward a fleeing animal's position alone leaves a predator trailing a few pixels behind and never within reach. Matching velocity is not lead pursuit: the predator still steers at where the prey is.)* |
| Keeping near a partner (within `KEEP`) | The partner's velocity. |
| Fleeing | `flee × top speed`, where `flee` is today's unit flee direction with its veer. |
| Roaming, `wander` | The current heading turned by today's random drift of up to `WANDER` radians, at cruise speed. |
| Roaming, `spiral` | The current heading turned by today's spiral term (`turn_sign × k²`, from energy as today), at cruise speed. |
| A fed hunter within its food range | Roams, as today. |

**Cruise speed** keeps today's rule that a well-fed consumer dawdles: `top speed × min(1, 0.25 M / E)`. Fleeing and closing on a distant partner use top speed, as today's "rushing" does. *(Claude's call: without it a fed consumer would roam at top speed and spend energy on nothing.)*

A consumer at rest has no heading; roaming then starts from a random direction. The cancel case of the flee push, which today keeps `o.dir`, keeps the heading of the current velocity, or a random one at rest.

### Eating

A hunter eats when its target's next position (its position plus its velocity) is within 1 px after moving, as today's base reach. The turning-circle reach rule is deleted: arrival braking replaces it.

## Settings

Per consumer species:

| Removed | Added | Changed meaning, new id |
|---|---|---|
| Speed | Thrust | Bite → Bite (share of max energy), `…BiteShare` |
| Move energy | Drag | Starting energy → Starting energy (share), `…StartShare` |
| Max energy | Energy per unit of work | Reproduction threshold → (share), `…ReproShare` |
| Turning radius | Resting cost (per unit of mass per frame) | |
| | Capacity per lean mass | |
| | Full mass (× lean) | |

The per-animal speed roll at birth (species speed ± 0.5, not inherited) is deleted. Seeded consumers and newborns start at rest.

Defaults are tuned in the page's world, where `screen_factor` is 2. Default thrust and drag are tuned so that a size-1 animal at half energy reaches today's top speed (0.42 for animals, 0.5 for predators, before `screen_factor`) within about 20 frames. Default work and resting costs are tuned so that such an animal cruising at that speed spends about today's move energy per frame (0.1 for animals, 0.09 for predators), roughly half to resting and half to work.

## Tests

The movement tests that assert headings, the turning radius or the reach rule are rewritten against velocities. At least:

- A heavier consumer (more energy, same size) reaches a given speed more slowly than a lighter one under the same thrust.
- Top speed under steady thrust is `F / c`, independent of mass.
- A hunter heading for a plant from any start comes to rest on it and eats, with no orbit, for a range of masses.
- A predator chasing an animal that flees in a straight line at the animal's top speed, slower than the predator's, catches and eats it.
- Max energy scales with size squared; bite, starting energy and the reproduction threshold scale with max energy.
- A stationary consumer spends `rest_cost × m` per frame; one accelerating spends more.
- No behaviour applies a steering force longer than `F`, including `wander`.

## Left to the builder

- The exact default numbers for thrust, drag, work cost and resting cost, within the tuning targets above, and their breeding bounds.
- How the WGSL is factored: one steering function fed a desired velocity is the expected shape.
- How `repair` expresses the share constraint and rounds the new genes.
