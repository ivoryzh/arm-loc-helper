# Universal Robot Arm Visualizer & Script Helper

A web-based interactive tool built with React and Three.js to parse Universal Robot `.script` files and visualize arm trajectories natively in the browser. It allows engineers to load UR3, UR5, or UR10 models, extract waypoints, and preview simulated robotic paths interactively without requiring heavy ROS installations or local dependencies.

## Key Features

- **Real-Time 3D Rendering**: High-performance browser-based visualization of URDF models using Three.js and React Three Fiber.
- **Dynamic `.script` Parsing**: Instantly uploads and parses raw URScript files, extracting `movej` and `movel` sequences.
- **Interactive Trajectories**: Visualizes the path segments the robot will take between parsed points, complete with selectable segments.
- **TCP Orientation Indicators**: A glowing cyan indicator attached to the tool flange (`tool0`) visually confirms the exact Z-axis rotation and orientation of the end-effector at each point.
- **Clean Aesthetic UI**: Built with a custom glassmorphism design system supporting dynamic Light and Dark modes.
- **Zero-Bloat Repository**: 3D mesh files are completely externalized to a CDN to keep the Git repository incredibly lightweight.
- **Trays from taught corners**: mark a point as well A1 of a tray, pick the taught points of its last well in row A and first well of the last row, and every well is placed, even on a tray at an angle to the robot.
- **Python driver generation**: download an `ArmManager` class with one method per waypoint and per tray.
- **Instrument models**: a METTLER TOLEDO Quantos powder doser (from [ChemLab-Assets](#third-party-assets)) appears under the script's balance waypoint, and its front and side doors open and close as the deck's code would open them.

## Where this is going: lab decks from standard parts

The bigger idea is that every piece of a self-driving lab deck comes as two halves that belong together:

- **a 3D asset**: the instrument's geometry, its moving parts (doors, lids) as joints, and named points on it, such as where a vial stands on a balance pan;
- **code**: the driver whose methods a workflow (for example in IvoryOS) calls: `move_to_Plate_A1("C7")`, `open_balance_door(door="side")`.

With both, building a new deck means assembling parts: place the instruments, teach one point on each, and the 3D view lays out the rest while the code to drive them is generated or imported, not written again. Two labs with the same instrument would share the same model and the same code, so decks become standard, comparable and easier to hand on.

### What exists today

This repository is the first piece of that, built around one UR arm and one deck (the LLE deck):

| Part | 3D | Code | How it is placed |
|---|---|---|---|
| UR3/5/10 arm | URDF, meshes from a CDN | generated `ArmManager` (`ur_rtde`, `ti_robots` or `cri`) and `python/ur_arm.py` | at the origin; waypoints from the `.script` |
| Trays (well plates, vial racks) | wells laid out from rows × cols | one method per tray, wells as a `Literal` type | from taught corners (A1, last well of row A, first well of the last row) |
| Quantos powder doser | ChemLab-Assets URDF, doors move | not here: the LLE deck's own `open_balance_door` / `close_balance_door` | under a waypoint found by name (`Bal_Holder_In_p` or `Balance_Vial_In_p`), with its offsets written in `Quantos.tsx` |
| Other equipment (`easymax.glb`) | a plain `.glb`, no joints | none | by hand, saved with Save Layout in `src/scene_config.json` |

### What is missing

- **One description per instrument.** The Quantos is a component of its own with its placement written in code. A small instrument file could say instead which asset to load, which point on it a taught waypoint stands for (ChemLab-Assets' geometry manifests already name such points, for example the Quantos `container_seat`), which joints its actions move, and which driver class and methods go with it. The Quantos would be the first entry and trays the second.
- **A deck file.** `scene_config.json` saves where hand-placed models sit. A deck file would also list the instruments and the waypoint each one hangs from, so that file and the `.script` rebuild the whole deck.
- **Instrument code beside the arm code.** The generated `ArmManager` only moves the arm and the gripper. An instrument's actions (open a door, dose) live in each lab's own deck code; for a standard they should come with the instrument, as `ur_arm.py` comes with the arm.
- **More parts.** ChemLab-Assets has 203 instruments and 62 pieces of labware (vials, well plates, tip racks) with joints and grasp points; each one wired up as above is a model nobody has to build again. Its licence is non-commercial, which suits academic labs; commercial use would need models of its own.

## Using the generated ArmManager (ur_rtde target)

The default target needs only public packages. Download both files from the page, the generated class and `ur_arm.py`, keep them side by side, and:

```bash
pip install ur-rtde
```

```python
from lab_converted import ArmManager

arm = ArmManager("192.168.1.10")          # simulate=True to try it without the robot
arm.move_to_Home()                         # joint move to the taught joint angles
arm.open_gripper()
arm.move_to_Plate_A1("C7", above_mm=50)    # straight line to 50 mm above well C7
arm.move_to_Plate_A1("C7", speed_factor=0.3)
held = arm.close_gripper()                 # True when the gripper stopped on something
```

The robot must be in Remote Control mode, and a Robotiq gripper needs the Robotiq URCap installed (pass `gripper=False` without one). After re-teaching points on the pendant, `ArmManager(host, script_path="new_export.script")` picks up the new values without generating again.

## Architecture & Dependencies

This project relies on a modern frontend stack to handle complex 3D math and UI rendering:

- **React 19 & TypeScript**: Core application framework.
- **Vite**: Ultra-fast build tool and development server.
- **Three.js & @react-three/fiber**: The foundation for rendering the 3D canvas and interacting with the scene graph using React components.
- **urdf-loader**: A specialized loader that parses standard XML `.urdf` robot descriptions.
- **Lucide React**: Scalable SVG icons for the user interface.

### 3D Mesh Strategy (CDN Integration)
A standard Universal Robot URDF requires dozens of high-quality `.dae` (Collada) and `.stl` mesh files for collision and visual geometries, usually totaling over 100MB. 

To avoid bloating this Git repository with heavy 3D assets, this project implements a highly optimized CDN strategy. The core `urdf-loader` is configured to intercept `package://ur_description` URLs and dynamically fetch the physical 3D meshes over the network from the official `ros-industrial/universal_robot` repository using the **jsDelivr CDN**. 

Because of this, the repository only needs to store the tiny text-based `.urdf` files (`ur3.urdf`, `ur5.urdf`, `ur10.urdf`) in the `public/` directory!

## Local Development

To run this project locally, ensure you have Node.js installed, then execute:

```bash
# Install dependencies
npm install

# Start the local development server
npm run dev
```

The Quantos model is not in this repository (see [Third-party assets](#third-party-assets)). To see it, download it once into the gitignored `public/vendor/`:

```bash
node scripts/fetch-quantos.mjs
```

Without it, everything else works and the Quantos panel says the model is missing.

Tests (the Python runtime, and the code the page generates):

```bash
uv run --no-project --with pytest python -m pytest python/tests -q
```

## Production Build & Deployment

The application is fully configured as a Single-Page Application (SPA) and is ready for production.

```bash
# Create an optimized production build in the /dist folder
npm run build
```

### Vercel Deployment
This project is configured for seamless deployment to Vercel. 
1. Push the code to a GitHub repository.
2. Connect the repository in your Vercel Dashboard.
3. Deploy! Vercel will automatically detect the Vite framework and build the project. 

*Note: A `vercel.json` file is included in the root to ensure proper routing rewrites for the SPA.*

## Third-party assets

### Quantos Q2 model: ChemLab-Assets

The METTLER TOLEDO Quantos Q2 + XPE206DR model (`mt_quantos_q2`: a URDF with OBJ meshes and working door joints) is from **ChemLab-Assets**, release 1.5.0, by Zirui Song, Jiadong Zhang, Jiahao Zhang, Xiaosong Ma, Xiaojun Chang and Xiuying Chen (Mohamed bin Zayed University of Artificial Intelligence): [dataset on Hugging Face](https://huggingface.co/datasets/MBZUAI/ChemLab-Assets), [code on GitHub](https://github.com/mbzuai-nlp/ChemLab-Assets). ChemLab-Assets has 203 laboratory instruments and 62 pieces of labware built this way; the Quantos is the only one used here so far.

- **Licence**: the models are © 2026 the authors above, under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/): non-commercial use only, with credit. (ChemLab-Assets' code is MIT; none of it is used here.)
- **Not in this repository**: `node scripts/fetch-quantos.mjs` downloads it into `public/vendor/`, which is gitignored, so this repository holds nothing under non-commercial terms.
- **Changes**: the files are used as downloaded. At run time the page places the model under the script's balance waypoint, stands it on a box up to the bench, moves its touch terminal off the balance onto the bench, and moves its door joints.
- **Builds**: Vite copies `public/` into `dist/`, so a build made after the download carries the model (the IvoryOS plugin does), and the Quantos panel shows the credit. Share such a build for non-commercial use only. Vercel, deploying from GitHub as above, builds without the model.
- **Trademarks**: product names identify the modelled instrument only. Neither ChemLab-Assets nor this project is affiliated with METTLER TOLEDO.

If you publish work that uses it, cite the release:

```bibtex
@misc{song2026chemlabassets,
  title        = {ChemLab-Assets: Simulation-Ready Chemistry Laboratory
                  Instruments with Executable Behaviour Contracts},
  author       = {Song, Zirui and Zhang, Jiadong and Zhang, Jiahao and
                  Ma, Xiaosong and Chang, Xiaojun and Chen, Xiuying},
  year         = {2026},
  howpublished = {\url{https://huggingface.co/datasets/MBZUAI/ChemLab-Assets}},
  note         = {Dataset, release 1.5.0}
}
```

### Universal Robots meshes

The arm's meshes are fetched at run time from [ros-industrial/universal_robot](https://github.com/ros-industrial/universal_robot) through jsDelivr (see [3D Mesh Strategy](#3d-mesh-strategy-cdn-integration)); only the `.urdf` text files are in `public/`.
