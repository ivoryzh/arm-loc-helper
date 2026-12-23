# arm-loc-helper: Agent Guidelines

## What this is

A deck editor for a robot arm (Universal Robots first), plus the Python runtime its exports run on.
In the browser (Vite + React + react-three-fiber), you place components (trays, stations,
side-load racks, obstacle blocks) and safe points in the robot's base frame, import URScript
waypoints, read the checks, preview calls on the arm, and export one Python file: the runtime
(`arm_loc_helper/runtime.py`, verbatim) + the deck as data + a class with typed methods named after
the deck's locations. That class is the deliverable: a standalone `ur_rtde` controller that
IvoryOS also picks up as an instrument.

## Invariants (break one and the tests should fail; if they do not, add the test)

1. **The preview plans what the robot runs.** `src/lib/planner.ts` mirrors `ArmController._plan` in
   `runtime.py` step for step (same Dijkstra, ties broken by name, same plain-sqrt distances, same
   step names). `tests/deck.test.ts` runs the exported file under Python and compares the plans.
   Change one side and you must change the other.
2. **The runtime is stdlib-only and runs on Python 3.9.** It is copied into every export. No
   `from __future__ import annotations` (IvoryOS reads real annotations) and no `X | Y` types.
   `ur_rtde` is imported only inside `URDriver` / `DigitalOutputGripper`.
3. **Every move goes through the safe network**, except `recover()`, which is explicit and
   documented as such. Unknown position → `MotionError` until `recover()`; a failed move → unknown.
4. **Frames:** everything is in the UR `base` frame (z up, metres; URScript poses with axis-angle
   rotations), for the TCP in `project.robot.tcp`. On screen the URDF's `base_link` is turned π
   about z (`RobotArm.tsx`), and `THREE.Object3D.DEFAULT_UP` is z (`Scene.tsx`).
5. **No absolute runtime paths** in `src/` (`fetch('/x')`, `'/ur5.urdf'`). The same build is served
   from a domain root (Vercel), from `/plugins/arm_loc_helper/` (ivoryos-next) and by
   `python -m arm_loc_helper`. Use `${import.meta.env.BASE_URL}x` (see `RobotArm.tsx`).
6. **The exported class's public surface is what IvoryOS shows.** Keep helpers `_private`;
   location and safe-point parameters are `Literal[...]` so they become dropdowns.
7. **A driver binding is read the same way on both sides.** `bindingTargets` in
   `src/lib/instruments.ts` (the inspector's buttons) and `targets` in `arm_loc_helper/twin.py` (the
   live twin) turn a call into joint targets identically; `tests/instruments.test.ts` runs both on the
   same calls. The binding format (`sdl-twin-binding/1`) belongs to sdl-instrument-models: do not
   extend it here.
8. **The model table repeats the copied files.** `INSTRUMENTS` in `instruments.ts` holds each model's
   joint limits, named points and envelope so that deck geometry needs nothing loaded; the test checks
   them against `public/instruments/<id>/`. Never edit the copied files: change them in
   sdl-instrument-models and copy again (`SOURCE.md` names the commit).

## Layout

- `arm_loc_helper/`: the Python package. `runtime.py` (ArmController, SimDriver, URDriver,
  RobotiqGripper, DigitalOutputGripper), `next_plugin.py` (ivoryos-edge Plugin, `placement="tab"`),
  `__main__.py` (serves `static/`), `static/` (the built page: `npm run build`, committed).
- `arm_loc_helper/twin.py` (stdlib only, like the runtime): reads the models in `static/instruments/`,
  a call's joint targets, the state kept per mirrored instrument, and `keyworded` (why: `Plugin.observe`
  reports keyword arguments only). `next_plugin.py` wires it up: `on_start` finds each deck instrument's
  binding by class, `observe(..., starts=True)` on the bound methods, `publish` the whole state (the
  page gets only the last message when it connects), `GET api/twin`, and `mirror()` for a wrapped driver.
- `src/lib/`: everything that is not drawing. `instruments.ts` (instrument models and bindings),
  `twin.ts` (the moving parts' view: a ref in the store, like the arm's, never React state), `live.ts`
  (the plugin's websocket, relative to the page). `deck.ts` (model + geometry), `planner.ts`,
  `motion.ts`, `checks.ts`, `kinematics.ts` + `robots.ts`, `tools.ts` (end effectors and mount presets:
  drawing only, the TCP is the truth), `runtimeDeck.ts` (export format),
  `generator.ts`, `parser.ts`, `teach.ts`, `storage.ts`, `demo.ts`.
- `src/components/3d/`: the scene; `src/components/ui/`: the panels; `src/state.tsx`: the store
  (undo/redo, selection, and the per-frame `arm` ref the scene reads, kept out of React state).
- An instrument from a model is `kind: 'instrument'` with `model`; it has no slots. A place the arm goes
  to on it is a station or one-slot side rack with `anchor: {to, frame, yaw}`: `resolveAnchors` (run by
  the store on every change, by `normalizeProject` and by `demoProject`) keeps its x, y, z and yaw on
  the model's named point, so the planner, the export and the checks see an ordinary location.
  `normalizeProject` rebuilds components field by field: a new field must be added there or it is lost
  on load.
- `public/instruments/<id>/`: a copied instrument model (URDF, one OBJ per link, bindings, `SOURCE.md`).
- `public/*.urdf`: ros-industrial URDFs; `scripts/make_e_series_urdf.py` derives UR5e/UR10e from
  UR3e. `public/robotiq_*.urdf`, `public/onrobot_rg*.urdf`: the grippers (root on the flange, z out, fingers opening along x;
  the driving joint and its open/closed values are in `tools.ts`). The RG2 and RG6 URDFs also have `mount_joint`: the body is the fixed part and the bracket turns against it, because a tool is drawn back from its fingertips (`ToolTilt` in `tools.ts`). `public/hande_pin_finger_*.stl`: the
  lab's own Hand-E fingers, from `scripts/make_hande_pin_fingers.py <CAD export>`. A skill poses the tool's grip frame, not its TCP frame (`gripFrame` in `tools.ts`, `gripOf` in `deck.ts`): they are the same but for pin fingers out at their pins, which grip along the pins. Slot and safe-point poses, the tilt check and the drawn items all go through it. A component's `openTo` (% of the stroke, 100 fully open) is exported as the location's `open`, carried on the plan's open steps as `percent` on both sides (`planner.ts`, `runtime.py`), and reaches a gripper as `open_to(percent)`. `public/bracket_90.stl`: the 90° bracket, from `scripts/make_bracket_mesh.py <CAD export>` (`BRACKET_90` in `tools.ts` has its two dimensions). The `.glb` files in `public/` are unused (kept out of the package by `.gitignore`).

## Commands

```bash
npm install && npm run dev      # editor
npm test                        # vitest (needs python3 on PATH for the export tests)
npm run build                   # tsc -b && vite build -> arm_loc_helper/static (dist/ when VERCEL=1)
npx oxlint src
uv venv && uv pip install -e ".[test]" && .venv/bin/python -m pytest
```

`tests/test_plugin.py` and the plugin test in `tests/test_twin.py` run under ivoryos-next only when
`ivoryos_edge` is installed (e.g. `PYTHONPATH=. <sibling checkout>/.venv/bin/python -m pytest tests`);
both need the built page (`npm run build`), which is where the plugin reads the models from.
