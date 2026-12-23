# Arm Location Helper

A teach pendant gives you numbers like `p[0.412, -0.188, 0.093, 2.221, -2.221, 0.0]`. Nobody can
read where that is, which way the gripper points, or how the arm will get there. Arm Location
Helper shows them in 3D. You lay out the deck around the arm (trays, stations, side-load racks,
instruments, safe points) and watch every move play out on a model of the arm. The tool then
exports one Python file: a pick-and-place controller that only moves along the paths you laid out.

![Arm Location Helper](docs/arm-loc-helper.png)

It is part of the [IvoryOS](https://ivoryos.ai) ecosystem but needs none of it. It runs as a web page
(no install), as `python -m arm_loc_helper`, or as a tab in ivoryos-next. The exported controller
is a plain Python class: IvoryOS picks it up as an instrument with dropdowns for the locations, and
anything else can import it.

Universal Robots arms come first (UR3, UR5, UR10 and their e-series), driven through
[ur_rtde](https://sdurobotics.gitlab.io/ur_rtde/). The design leaves room for other arms (see
*Another robot* below).

## What it does

1. **Pick the arm, its end effector and its TCP** (the gripper's fingertips, as on the pendant).
   Poses are TCP poses in the robot's base frame, the frame URScript and the pendant use. The end
   effector (Robotiq Hand-E with standard or pin fingers, 2F-85 or 2F-140, or OnRobot RG2 or RG6) and its mount (straight, or on
   a 90° bracket) fill in a nominal TCP and draw the gripper on the arm; a TCP typed in or read from
   a script always wins. The RG2 and RG6 bolt to their own bracket straight or turned 90°, so their 90° mount is that and
   adds no bracket, and their fingers always open along the axis they turn about. *Fingers open along* turns the drawn gripper a quarter turn about its own
   axis, for one bolted on that way (as on the 90° bracket).
2. **Import a `.script`** saved by Polyscope. Its waypoints (`Waypoint_1_p` and `Waypoint_1_q` become
   one waypoint), its `set_tcp(...)` and the order of its moves show up on the deck. Click a
   waypoint to build a tray, station, rack or safe point on it.
3. **Drag components onto the bench**, or build them on taught waypoints. Each component has a
   **skill**, the way the arm goes in and out of it:
   - **Top-down** (trays, plates, balances, cappers): the tool points straight down, and the arm goes
     in and out vertically. That covers almost all lab pick-and-place.
   - **Side-load** (a rack that stands up: a grid of rows × columns holding slides, plates, tubes,
     a hotel, a drawer): the tool is horizontal, and the arm goes in and out along the rack's axis.
     Its slots are drawn as dots, since a rack does not say what it holds.

   An **instrument from a model** (the XPR Automatic balance, so far) is drawn as it is, with its
   moving parts, and the arm goes to its named points: see *Instrument models* below.

   Each component also says how far the gripper **opens** there, as a percentage of its stroke (100,
   fully, by default): before a pick, and to let go on a place. On a tray of vials standing close
   together, less keeps the fingers out of the vials either side.
4. **Place safe points and link them.** The arm travels between stations only through safe points:
   safe point → the station's safe point → approach point → slot, and back out the same way. With
   three safe points, any location can reach any other along a path you laid out.
5. **Read the checks.** They catch slots out of reach, poses that only work with the elbow down,
   and a taught pose that is 2.9° off vertical (with **Snap to vertical**). They catch a gripper that
   opens into the next vial, or not enough for its own, and offer the percentage in between. They also catch racks
   that are not square to the robot, safe points below their stations, safe points cut off from
   home, and a script whose TCP differs from the deck's.
6. **Preview a call** (`transfer`, `pick`, `place`, …) on the Motion tab. The arm moves the way a UR
   does: joint moves between safe points, straight lines into slots, with the item in the gripper.
   A stretch that leaves the arm's reach or flips the wrist is flagged before anything plays.
7. **Export the controller** on the Python tab.

## The exported controller

One file, standard library only (plus `ur_rtde` for a real arm):

```python
from demo_deck_arm import DemoDeckArm

arm = DemoDeckArm()                                # simulation: prints every move
arm = DemoDeckArm(host="192.168.1.10", speed=0.3)  # the arm, through ur_rtde, at 30% speed

arm.transfer("vial_tray", "balance", source_index=5)
arm.pick_from_slide_rack(2)                        # one pick/place method per location
arm.place_on_capper()
arm.home()
```

| Method | What it does |
| --- | --- |
| `pick(location, index)` / `place(...)` / `transfer(source, destination, ...)` | Through the safe network to the slot's approach point, straight in, grip or release, straight out |
| `pick_from_<location>(index)`, `place_on_` / `place_in_<location>(index)` | The same, named after the deck's own locations |
| `move_above(...)`, `move_to(...)` | To the approach point, or into the slot without the gripper |
| `home()`, `go_to_safe_point(name)` | Along the safe network |
| `plan(action, ...)` | The moves a call would make, without moving |
| `check()` | Asks the robot whether every pose is reachable and within its safety limits |
| `recover(safe_point=None)` | The one move off the safe network: straight to a safe point after a stop or a jog |
| `where()`, `set_speed(f)`, `open_gripper(percent=100)`, `close_gripper()`, `disconnect()` | |

It refuses unsafe calls rather than guessing:
- **Unknown position.** At start-up it locates the arm against the safe points and approach points.
  If the arm is somewhere else (jogged by hand, or a move failed), nothing moves until you call
  `recover()`.
- **Gripper state.** It will not pick while holding something, place with an empty gripper, or
  carry on after a Robotiq gripper closes on nothing.
- **Safe points.** They are joint targets (taught joints are kept exactly), so the posture between
  stations is always the same.

Grippers: Robotiq 2F/Hand-E through the URCap socket (port 63352), a digital output (pneumatic,
tool I/O), or your own object with `open()` and `close()`.

A location's opening is a percentage of the stroke, 100 fully open and 0 closed, whatever the gripper
counts in (Robotiq's own scale runs the other way: 0 open to 255 closed, which the Robotiq driver
converts to, evenly between the two). Your own gripper takes it as `open_to(percent)`; one without
that method, and a digital output, open fully.

**In IvoryOS** it is an ordinary instrument. Create it in your deck script, and every method shows
up in the workflow designer, with the locations and safe points as dropdowns (the exported class
types them as `Literal[...]`):

```python
import ivoryos_edge
from demo_deck_arm import DemoDeckArm

arm = DemoDeckArm()        # host="..." for the robot

if __name__ == "__main__":
    ivoryos_edge.run(__name__)
```

The same runtime is importable from the package, for decks kept as JSON (the Python tab's
`deck.json`):

```python
import json
from arm_loc_helper.runtime import ArmController
arm = ArmController(json.load(open("demo_deck_arm.deck.json")), host=None)
```

## Instrument models

An ordinary *Instrument* is a box to keep clear of. An instrument **from a model** is the real
shape: a URDF with one mesh per link, copied into `public/instruments/<id>/` from
[sdl-instrument-models](https://github.com/ivoryzh/sdl-instrument-models) (`SOURCE.md` there names
the commit). The first is the Mettler Toledo **XPR Automatic balance** with its Q3 dosing module.

- **Where it stands.** Its origin is the point on the bench under the centre of the weighing pan;
  at turn 0° the operator's side faces +X and its right door +Y. *Show the terminal* leaves the
  touch screen out when it stands somewhere else on your bench.
- **Moving parts.** The two side doors (160 mm) and the dosing module (150 mm down) each have a
  slider and two buttons in the inspector. The buttons move a part at the speed the URDF allows it
  (50 mm/s); the slider puts it there.
- **Named points as locations.** The model names the points a robot works at: `pan_frame` (where a
  vial stands) and `dosing_head_mount` (where a dosing head hangs). *Make it a location for the arm*
  adds a location that rides on that point: move or turn the instrument and it follows, and it is
  exported like any other (`xpr_balance_pan`). A new balance comes with its pan as a location, entered
  through the door that faces the arm. *Way in* chooses between the point's own entries:
  - *Through the left / right door*: the side-load skill, the tool horizontal, straight in and out
    along the door's axis at the height it grips at.
  - *From above*: the top-down skill. On the real balance the dosing module and the draft shield's
    top panel are over the pan, so the Checks tab warns about it and offers a door instead.
- **Driver calls.** Each model comes with *driver bindings*: per method of the instrument's Python
  driver, the joints it moves when the call starts and when it returns (the format,
  `sdl-twin-binding/1`, is described in sdl-instrument-models' README). The inspector plays each
  bound method as a button, with nothing connected: `open_door(door="LeftOuter")` slides the left
  door open, `start_automated_dosing(…)` lowers the dosing module and brings it home.
- **Live twin.** Run as the ivoryos-next plugin (below), the page follows the deck's own balance:
  when IvoryOS calls `open_door`, the door here opens while the call runs. The plugin watches every
  instrument whose class has a binding among the packaged models, and publishes the joints after
  each call. A deck that wraps the driver in its own class names the object to watch:

  ```python
  from arm_loc_helper.next_plugin import mirror, plugin

  balance = Balance(host)                 # the deck's own class, shown in IvoryOS as "balance"
  mirror("balance", balance.quan)         # the MTXPRBalance inside it
  ivoryos_edge.run(__name__, plugins=[plugin])
  ```

  `mirror("balance", binding="my_balance.binding.json")` gives a binding for a class that has none
  packaged. With more than one balance on the deck, *Mirrors* in the inspector says which one an
  instrument on the page follows.

What it does not do yet, so that nobody takes the picture for more than it is:

- **The way to the pan is one straight line.** A real visit goes in through the open door a little
  high and then lowers the vial onto the pan; here the arm goes in and out at the height it grips
  at. That needs an approach with two legs in both planners (`planner.ts` and `runtime.py`).
- **The arm's controller does not know the doors.** Nothing stops the arm from being sent in with
  the door closed; the Checks tab says which part must be where. Open the door with the balance's
  own call first, and wait for it to return.
- **The twin follows calls, it does not read the instrument.** The joints start closed and home and
  move as the calls say. A door moved by hand, or open before the deck started, is not seen.
- **Taken on trust in the XPR binding**, and written in its notes: that `LeftOuter` is the door on
  the operator's left (the model's `left_door_joint`), that `set_door_position` is a percentage,
  and that a dosing call lowers the module all the way and homes it when it returns (the driver does
  not report the module's height). None is confirmed on a real balance yet.
- **The dosing head and the powder are not drawn**, and there are no collision checks against the
  model: it is there to be seen and to be programmed against.

Another instrument: copy its `urdf/`, `meshes/` and `bindings/` into `public/instruments/<id>/` with
a `SOURCE.md`, add an entry to `INSTRUMENTS` in `src/lib/instruments.ts` (joints, named points and
their ways in, the envelope), and give its mesh materials colours in `InstrumentBody.tsx`.
`tests/instruments.test.ts` shows how the XPR's entry is checked against its files.

## Run it

**On the web**: the Vercel deployment. Nothing to install; decks stay in your browser and
in the `.deck.json` files you save.

**From Python**, no Node needed (the built page is in the package):

```bash
pip install "arm-loc-helper @ git+https://github.com/ivoryzh/arm-loc-helper.git"
python -m arm_loc_helper            # opens http://127.0.0.1:8765
```

**In ivoryos-next**, as a tab: `pip install "arm-loc-helper[edge]"`, then
`ivoryos_edge.run(__name__, plugins=[arm_loc_helper.next_plugin.plugin])`. There it is also a live
twin of the deck's instruments (see *Instrument models*); `GET /plugins/arm_loc_helper/api/twin`
says which instruments it mirrors and where their parts are.

## Develop

```bash
npm install
npm run dev          # the editor, hot reload
npm test             # kinematics against every URDF, the deck model, checks, parser, and the
                     # exported Python run for real, planning exactly what the preview shows
npm run build        # into arm_loc_helper/static (commit it); dist/ on Vercel

uv venv && uv pip install -e ".[test]"
.venv/bin/python -m pytest     # the runtime: routing, refusals, ur_rtde and Robotiq against fakes;
                               # the twin: bindings, the state kept from calls. With ivoryos_edge
                               # installed, also the plugin: a deck instrument mirrored over its websocket
```

| Where | What |
| --- | --- |
| `arm_loc_helper/runtime.py` | The controller runtime: `ArmController`, drivers, grippers. Copied verbatim into every export |
| `src/lib/deck.ts` | The deck model: components, skills, slot and approach geometry, safe points |
| `src/lib/planner.ts` | The same planning as the runtime, for the preview (a test compares the two) |
| `src/lib/kinematics.ts`, `robots.ts` | Closed-form UR kinematics (from Beaver's Bench), the arm catalogue |
| `src/lib/checks.ts` | The recommendations and their fixes |
| `src/lib/motion.ts` | Plans turned into joint trajectories, with reach and wrist-flip detection |
| `src/lib/generator.ts`, `runtimeDeck.ts` | The exported Python file and the deck data in it |
| `src/lib/parser.ts`, `teach.ts` | `.script` waypoints, and turning them into components and safe points |
| `src/lib/instruments.ts` | Instrument models (joints, named points, ways in) and how a driver binding is read |
| `src/lib/twin.ts`, `live.ts` | Where each instrument's moving parts are on screen; playing a call; following the plugin |
| `arm_loc_helper/twin.py` | The same reading of a binding in Python (a test compares the two), and the state the plugin publishes |
| `arm_loc_helper/next_plugin.py` | The ivoryos-next plugin: the page, and the live twin (`observe` + `publish`) |
| `public/instruments/` | The copied models: URDF, meshes, bindings, and where they came from |
| `src/components/` | The 3D scene (react-three-fiber) and the panels |

The URDFs are ros-industrial's; the meshes load from jsDelivr, so the repository holds only the text
files. Its CB3 meshes (UR3, UR5, UR10) come about half as bright as its e-Series ones, so they are
repainted in the e-Series' colours as they load (`PAINT` in `src/lib/robots.ts`). `scripts/make_e_series_urdf.py` writes the UR5e and UR10e URDFs from the UR3e one, using the
numbers in ur_description's config.

The gripper URDFs (`public/robotiq_*.urdf`, `public/onrobot_rg*.urdf`) are the visuals and joints of
three open descriptions, written out as plain URDF: the 2F-85 and 2F-140 from PickNik's
[`robotiq_description`](https://github.com/PickNikRobotics/ros2_robotiq_gripper) (BSD-3-Clause),
the Hand-E from [`robotiq_hande_description`](https://github.com/AGH-CEAI/robotiq_hande_description)
(Apache-2.0), and the RG2 (v1) and RG6 (v2) from [`onrobot1_ros`](https://github.com/libishm1/onrobot1_ros) (MIT,
after ikalevatykh's `onrobot_ros`). Their meshes also load from jsDelivr, pinned to a commit (`TOOL_PACKAGES` in
`src/lib/tools.ts`); until they arrive, or if they do not, the arm carries a stand-in of boxes.

*Robotiq Hand-E, pin fingers* swaps the standard fingertips for the lab's own: fingers with bosses
that hold pins, for a gripper on the 90° bracket to pick from above with the wrist pointing down.
It is the only tool drawn with pins; on the others the 90° bracket's TCP is on the gripper's own axis.
Its two meshes (`public/hande_pin_finger_*.stl`) are in the repository, written by
`scripts/make_hande_pin_fingers.py` from the CAD export; the pins are fixed in the bosses, gripping
38.5 mm from the gripper's axis, and turn with the gripper. On the 90° bracket the TCP is in the middle
of the four pins, and the tool grips along them: a top-down pick hangs the pins over the item with the
gripper lying flat, and a side-load pokes them into the rack (`gripFrame` in `src/lib/tools.ts`; a taught
orientation is kept as taught). In the preview the fingers close on what they pick up: to a vial's width,
or until all four pins touch it.

The 90° bracket is the lab's own too (`public/bracket_90.stl`, written by `scripts/make_bracket_mesh.py`
from its CAD export): it bolts to the flange's 50 mm bolt circle and holds the gripper 42.5 mm out from
the flange's axis, with the gripper's axis 38.5 mm from the flange's face. The 90° preset is sized from
it. A typed TCP that the bracket could not hold (a gripper hung lower, say) gets a stand-in L of boxes.

### Another robot

An arm is an entry in `src/lib/robots.ts` (kinematics, URDF, reach) and a driver class in
`runtime.py` with `move_joints`, `move_joints_to_pose`, `move_linear`, `actual_q`,
`actual_pose`, `reachable` and `close`. Pass it as `ArmController(deck, driver=MyDriver(...))`.
The editor's IK is UR-specific (closed form); another geometry needs its own solver.
