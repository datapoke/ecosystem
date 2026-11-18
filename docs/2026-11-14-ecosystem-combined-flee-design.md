# An animal flees the combined push of every predator it fears

**Date:** 2026-11-14<br>
**Project:** `docker-images/ecosystem/ecosystem.html`<br>
**Size:** a small change.<br>
**Status:** Chris chose the approach (option 1) on 2026-11-14. This written design awaits his approval.

## Intent

Chris asked whether real animals fear more than one predator at a time, then pointed at the simulation. Real prey weigh every predator near them. In the simulation, an animal weighs only the nearest one, so an animal fleeing one predator can run straight into a second. The goal is for an animal to weigh every predator within its fear distance.

## How it works today

- At each retarget (every `RETARGET` = 20 frames), `search(SEARCH_THREAT, …)` returns the nearest predator within the fear distance, and the animal stores it in `focus`.
- On each frame in between, the animal reads that predator's current position and runs straight away from it, plus a random veer of up to `FLEE_JINK`. The veer is fixed for the interval.
- A threat takes priority over food and partners: with a threat in `focus`, the animal searches for neither.

## Approaches

1. **Store one flee heading** (chosen). At each retarget, every predator within the fear distance pushes the animal away, and the animal holds the heading of the combined push for the interval. The search costs the same as today. The cost is that the animal does not see a predator move until the next retarget: at its default speed of 0.6 px a frame, a predator moves 12 px in an interval, against a 64 px fear distance.
2. **Track the nearest three.** Store three predator slots and recompute the push from their current positions each frame. This keeps today's frame-by-frame tracking, but adds six `u32` fields to every `Org` across all three species.
3. **Search every frame.** Rejected: it runs the threat search 20 times as often.

## Design

- **The push.** Each predator the threat search accepts at distance `d` pushes the animal straight away from it with weight `(fear − d) / fear`, so a predator at the fear distance pushes with zero weight and one next to the animal pushes with weight 1. The animal sums the pushes. *(Claude's call, offered to Chris before he chose.)*
- **The heading.** The animal flees along the sum's direction plus today's veer, computed once at the retarget, and holds that heading for the interval at top speed, as it does today.
- **State.** `Org` gains one `vec2f` field, `flee`, the unit vector of the flee heading; zero means the animal is not fleeing. `focus` then holds only food or a partner, and `fleeing` reads from `flee` rather than from the species in `focus`. *(Chris, 2026-11-14, on Claude's recommendation during planning: `Org` is 8-byte aligned, so a `vec2f` and an `f32` both take it from 72 to 80 bytes, and a zero `vec2f` needs no sentinel that every `Org` builder must remember to set.)*
- **Priority.** An animal that is fleeing searches for neither food nor a partner, as today.
- **One walk.** The threat sum reuses the candidate walk in `search`, including its budget sampling. It never forks a second copy of that loop. Under sampling, the sum covers a sample of the predators, which still points the right way. *(Claude's call.)*
- **A push that cancels out.** When the pushes cancel to zero, the animal keeps its current heading plus the veer. *(Claude's call.)*
- **A predator that dies mid-interval.** The animal keeps fleeing until the next retarget, where today it stops at once. This follows from approach 1.
- **Saved runs.** Adding the field changes `ORG.wgsl`, so a run saved before this change is not resumed, and `tests/persist.test.js` already covers that. There is no migrator.

## Tests

- Rewrite the fear tests that read the threat from `focus` (`tests/life.test.js:66`, `:88-92` and `:137`) to read `flee`, and assert that `focus` is `NONE` while the animal flees.
- Add a test that fails under nearest-only steering: two or more predators placed so the combined heading differs from the heading away from the nearest predator by more than `FLEE_JINK`. Seed a fear distance that differs from the default of 64.
- Add a test that a predator beyond the fear distance adds nothing to the push.

## Left to the builder

- How `search` returns the sum alongside its index, for example through a `ptr<function, vec2f>` out-parameter.
