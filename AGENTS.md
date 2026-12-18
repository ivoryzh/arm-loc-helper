# arm-loc-helper — Agent Guidelines

## What this is

A standalone, client-side-only Vite/React/Three.js tool ("URScript Visualizer"): drop in a Universal Robot `.script` file, it regex-parses named waypoints (`global VAR = p[x,y,z,rx,ry,rz]`) and the `movej/movel/movep` sequence, renders the UR3/5/10 arm and its path live in 3D (via `urdf-loader`, meshes pulled from a CDN — the repo only ships the tiny `.urdf` text files), lets you flag any waypoint as a tray (rows × cols, spaced by dx/dy or by two more taught corner points), and generates + downloads a Python `ArmManager` class for one of three targets (`ur_rtde`, the default and public one; `ti_robots`; `cri`). No backend — `server/` is dead scaffolding (an unused `ws` dependency, no actual server file); everything runs in the browser.

## Where it is heading

The goal is self-driving lab decks built from standard parts: each instrument comes as a 3D asset (geometry, working joints, named points such as where a vial stands) plus the code that drives it, so a new deck is placing instruments, teaching one point on each, and generating or importing the code. What exists is the first piece, around one UR arm and the LLE deck: the arm, trays, and one instrument (the Quantos) wired by hand. The README's "Where this is going" section has the table of what exists and the list of what is missing. When adding an instrument, move toward that (a description of the asset, its anchor point and its actions) rather than another hard-wired component like `Quantos.tsx`, and prefer ChemLab-Assets models, which already name their anchor points (`geometry_manifest.json` `ports`), fetched like the Quantos and never committed.

## It ships two ways — both from the exact same build

1. **Standalone**, deployed to Vercel at a domain root (`vercel.json`'s SPA rewrite).
2. **Embedded as an IvoryOS Core plugin** — see `/Users/ivoryzhang/PycharmProjects/ivoryos-nextgen` (a separate repo; Core's `AGENTS.md` section 10 documents the plugin contract in full). Build (`npm run build`), then copy `dist/` into Core's `example/plugins/arm_loc_helper/` — Core auto-discovers it on startup and shows it in an iframe.

**Why one build works for both**: `vite.config.ts` sets `base: './'` (relative asset paths), so the same `dist/` resolves correctly whether it's served from a domain root or mounted under a subpath like `/plugins/arm_loc_helper/`. **This is the one constraint that matters for any future change**: never hardcode an absolute runtime path (`fetch('/foo.json')`, `'/ur5.urdf'`, etc.) anywhere in `src/` — it bypasses Vite's `base` rewriting entirely and breaks the plugin deployment while looking fine standalone (since standalone happens to be served from `/` where an absolute path is indistinguishable from a relative one). Use `` `${import.meta.env.BASE_URL}foo.json` `` instead — see `src/components/3d/RobotArm.tsx`'s `modelUrl` construction for the existing pattern; this was a real bug found and fixed when the plugin integration was first wired up.

## Local development

```bash
npm install
npm run dev       # dev server
npm run build     # tsc -b && vite build -> dist/
npm run preview   # serve dist/ locally to sanity-check a production build
```

Tests (Python runtime, plus the generated code as `src/lib` actually generates it, through `scripts/generate.ts` and Node):

```bash
uv run --no-project --with pytest python -m pytest python/tests -q
```

On Node before 22.18 that harness needs `--experimental-strip-types`, which the test passes.

## The `ur_rtde` target and `python/ur_arm.py`

The generated class imports `python/ur_arm.py`, a single file people keep beside it (the page offers it as a second download; `App.tsx` imports it with `?raw`, so the download is the file the tests run). **This repo is public, and the runtime is built from public interfaces only**: ur_rtde (`pip install ur-rtde`) for moveJ/moveL, and the Robotiq URCap's text socket on port 63352 for the gripper. Never copy or paraphrase code from `ti_robots` or any other private lab library into it; the `ti_robots` target only names its API.

- **Units are the robot's own**, as the .script holds them: metres and a rotation vector for poses, radians for joints. Only `above_mm` converts.
- **A PolyScope waypoint is `X_p` and/or `X_q`**; the generator pairs them into one `move_to_X(linear=False)` (joint move to `X_q`, or `linear=True` for a moveL to `X_p`). Only a pose: moveL. Only joints: moveJ.
- **Tray geometry is written twice and must agree**: `src/lib/tray.ts` (3D view, the other targets) and `Tray` in `ur_arm.py`. Taught corners: A1 is the tray's point, the last well of row A gives the column step, the first well of the last row gives the row step, so a tray at an angle or not level still lands on every well; points used as corners get no method of their own. `test_generated.py` checks the generated code against `Tray`.
- **Wells are a `Literal` type** (`Well_<tray>`), so IvoryOS shows a dropdown and its safety guard holds a step to real wells with nothing configured.
- **Safety defaults**: slow default speeds, `speed_factor` only scales them down, every move is checked with ur_rtde's `is*WithinSafetyLimits` first, and the gripper is activated on its first move, not on connect (activating moves the fingers).

## Traps

- **`src/scene_config.json` must not hold a `blob:` URL.** Save Layout writes the model list as it is, and an uploaded `.glb` is a `blob:` URL that is dead in the next session; one committed there made every page crash (the 3D view's error boundary) as soon as a script loaded. Point saved models at a file in `public/` (`./easymax.glb`).
- **The Quantos balance is not in the repo.** It is ChemLab-Assets' Quantos Q2 URDF (Song et al., MBZUAI, release 1.5.0; CC BY-NC 4.0: non-commercial use only, with credit; credited in its panel and in the README's "Third-party assets", which has the citation), downloaded by `node scripts/fetch-quantos.mjs` into the gitignored `public/vendor/`. It appears when a script has `Bal_Holder_In_p` or `Balance_Vial_In_p` (the LLE deck), with that waypoint on its pan, turned 90° counter-clockwise so the arm comes in through its left side door, on a box up to the bench, and its touch terminal detached onto the bench in front of the box; its doors open and close like the deck's `open_balance_door`/`close_balance_door(door=front|side|all)`. `src/components/3d/Quantos.tsx` loads it with its own `URDFLoader` subclass: `useLoader` keeps one loader per class, so setting `loadMeshCb` (these meshes are OBJ) on the shared one sent the arm's Collada meshes through the OBJ reader and the arm vanished.
