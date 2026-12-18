import type { ParsedLocation, GridConfig, ApiType } from '../types';
// '.ts' so `node --experimental-strip-types` can load this file for the Python tests (python/tests)
import { cornerNames, parseCoords, trayProblem, traySteps, wellNames } from './tray.ts';

const pyNum = (v: number) => String(Number(v.toPrecision(12)));
const pyVec = (v: number[]) => `[${v.map(pyNum).join(', ')}]`;

export const generatePython = (locs: ParsedLocation[], configs: Record<string, GridConfig>, api: ApiType, scriptName?: string): string => {
  if (api === 'ur_rtde') return generateUrRtde(locs, configs, scriptName);

  let pythonCode = `import time\n\n# Auto-generated ArmManager from URScript\n# Target API: ${api}\n\nclass ArmManager:\n    def __init__(self, robot_arm=None, gripper=None):\n        """\n        Initialize the ArmManager.\n        :param robot_arm: Instance of your robot controller\n        :param gripper: Instance of your gripper controller\n        """\n        self.robot = robot_arm\n        self.gripper = gripper\n        \n        # Hardcoded locations parsed from URScript\n        # Format: "Name": ("type", [coordinates])\n        self.locations = {\n`;

  locs.forEach(loc => {
    pythonCode += `            "${loc.name}": ("${loc.type}", ${loc.coordinates}),\n`;
  });

  pythonCode += `        }\n        \n        self.location_names = list(self.locations.keys())\n\n`;

  pythonCode += `    def open_gripper(self):\n        """Opens the gripper."""\n        if self.gripper:\n            self.gripper.open()\n        else:\n            print("Gripper not configured, cannot open.")\n            \n    def close_gripper(self):\n        """Closes the gripper."""\n        if self.gripper:\n            self.gripper.close()\n        else:\n            print("Gripper not configured, cannot close.")\n\n`;

  if (api === 'ti_robots') {
      pythonCode += `    def _move_cartesian(self, pose):\n        if self.robot:\n            self.robot.move_to_location(pose)\n        else:\n            print(f"Simulated cartesian move to: {pose}")\n\n`;
  } else {
      pythonCode += `    def _move_cartesian(self, pose):\n        if self.robot:\n            self.robot.move_linear(pose)\n        else:\n            print(f"Simulated cartesian move to: {pose}")\n\n`;
  }

  pythonCode += `    def _move_joints(self, joints):\n        if self.robot:\n            self.robot.move_joints(joints)\n        else:\n            print(f"Simulated joint move to: {joints}")\n\n`;

  pythonCode += `    # ==========================================\n    # Explicit Location Methods\n    # ==========================================\n`;

  locs.forEach(loc => {
    const config = configs[loc.name];

    if (loc.type === 'p' && config?.isGrid && !trayProblem(config, locs)) {
      const { colStep, rowStep } = traySteps(parseCoords(loc.coordinates), config, locs);
      pythonCode += `
    def move_to_${loc.name}_grid(self, index: int):
        """Move to indexed location on ${loc.name} grid (Cols: ${config.cols}, Rows: ${config.rows})"""
        cols = ${config.cols}
        rows = ${config.rows}
        col_step = ${pyVec(colStep)}
        row_step = ${pyVec(rowStep)}

        if index < 0 or index >= (cols * rows):
            raise ValueError(f"Index {index} out of bounds for ${loc.name} grid.")

        col = index % cols
        row = index // cols

        # Extract base coordinates (X, Y, Z, Rx, Ry, Rz)
        base_coords = list(self.locations["${loc.name}"][1])

        # Apply offsets
        for i in range(3):
            base_coords[i] += col * col_step[i] + row * row_step[i]

        print(f"Moving to ${loc.name} Grid Index {index} (Col: {col}, Row: {row})...")
        self._move_cartesian(base_coords)\n`;
    } else {
      if (loc.type === 'p') {
        pythonCode += `
    def move_to_${loc.name}(self):
        """Move to ${loc.name} (Cartesian)."""
        print(f"Moving to ${loc.name}...")
        self._move_cartesian(self.locations["${loc.name}"][1])\n`;
      } else {
        pythonCode += `
    def move_to_${loc.name}(self):
        """Move to ${loc.name} (Joints)."""
        print(f"Moving to ${loc.name}...")
        self._move_joints(self.locations["${loc.name}"][1])\n`;
      }
    }
  });

  return pythonCode;
};

// A waypoint as PolyScope exports it: X_p (pose) and X_q (joint angles), either or both.
interface Waypoint {
  base: string;
  p?: ParsedLocation;
  q?: ParsedLocation;
}

const groupWaypoints = (locs: ParsedLocation[]): Waypoint[] => {
  const groups = new Map<string, Waypoint>();
  locs.forEach(loc => {
    const slot = loc.type === 'p' ? 'p' : 'q';
    let base = loc.name.replace(/_(p|q)$/, '');
    if (groups.get(base)?.[slot]) base = loc.name; // a second point claiming the same name keeps its own
    const group = groups.get(base) ?? { base };
    group[slot] = loc;
    groups.set(base, group);
  });
  return [...groups.values()];
};

const literalAlias = (alias: string, names: string[]) => {
  const lines: string[] = [];
  for (let i = 0; i < names.length; i += 12) {
    lines.push('    ' + names.slice(i, i + 12).map(n => `"${n}"`).join(', ') + ',');
  }
  return `${alias} = Literal[\n${lines.join('\n')}\n]\n`;
};

// Target 'ur_rtde': the generated class drives the arm through python/ur_arm.py, which needs
// nothing but the public ur-rtde package and the Robotiq URCap's socket.
const generateUrRtde = (locs: ParsedLocation[], configs: Record<string, GridConfig>, scriptName?: string): string => {
  const source = scriptName || 'a URScript program';
  const corners = cornerNames(configs, locs);
  const waypoints = groupWaypoints(locs).filter(w => !(w.p && corners.has(w.p.name)));
  const trayOf = (w: Waypoint) => {
    const config = w.p ? configs[w.p.name] : undefined;
    return config?.isGrid && !trayProblem(config, locs) ? config : undefined;
  };
  const trays = waypoints.filter(trayOf);
  const poses = locs.filter(l => l.type === 'p');
  const joints = locs.filter(l => l.type !== 'p');

  let py = `"""Arm manager for ${source}, generated by URScript Visualizer (target: ur_rtde).

Needs ur_arm.py beside this file (download it from the same page) and \`pip install ur-rtde\`.
Poses are the robot's own units, as PolyScope writes them: metres plus a rotation vector in
radians. Joint positions are radians.
"""
from typing import ${trays.length ? 'Literal, ' : ''}Optional

from ur_arm import RobotiqGripper, Tray, URArm, load_script, offset
`;

  trays.forEach(w => {
    const config = trayOf(w)!;
    py += '\n' + literalAlias(`Well_${w.base}`, wellNames(config.rows, config.cols));
  });

  py += `

class ArmManager:
    """Named moves for the waypoints taught in ${source}."""

    # Taught on the pendant. A script_path given to ArmManager replaces these by name.
    POSES = {
${poses.map(l => `        "${l.name}": ${l.coordinates},`).join('\n')}
    }
    JOINTS = {
${joints.map(l => `        "${l.name}": ${l.coordinates},`).join('\n')}
    }

    def __init__(self, host: str, simulate: bool = False, gripper: bool = True, script_path: Optional[str] = None):
        """Connect to the arm at host, and to its Robotiq gripper unless gripper=False.

        simulate=True connects to nothing, for trying a workflow without the robot.
        script_path re-reads the taught points from a newer export of the same .script.
        """
        self.poses = dict(self.POSES)
        self.joints = dict(self.JOINTS)
        if script_path:
            taught = load_script(script_path)
            self.poses.update({k: v for k, v in taught.poses.items() if k in self.poses})
            self.joints.update({k: v for k, v in taught.joints.items() if k in self.joints})
        self.trays = {
`;

  trays.forEach(w => {
    const config = trayOf(w)!;
    const args = [`self.poses["${w.p!.name}"]`, `rows=${config.rows}`, `cols=${config.cols}`];
    if (config.mode === 'corners') {
      if (config.cols > 1) args.push(`row_end=self.poses["${config.rowEnd}"]`);
      if (config.rows > 1) args.push(`col_end=self.poses["${config.colEnd}"]`);
    } else {
      args.push(`pitch=(${pyNum(config.dx)}, ${pyNum(config.dy)})`);
    }
    py += `            "${w.base}": Tray(${args.join(', ')}),\n`;
  });

  py += `        }
        self.arm = URArm(host, simulate=simulate)
        self.gripper = RobotiqGripper(host, simulate=simulate) if gripper else None

    def open_gripper(self, position: float = 0.0) -> None:
        """Open the gripper (position 0.0 fully open, 1.0 fully closed)."""
        self._gripper().move(position)

    def close_gripper(self, position: float = 1.0) -> bool:
        """Close the gripper; True when it stopped on something, i.e. it is holding an object."""
        return self._gripper().move(position)

    def _gripper(self) -> RobotiqGripper:
        if self.gripper is None:
            raise RuntimeError("This ArmManager was made with gripper=False")
        return self.gripper
`;

  waypoints.forEach(w => {
    const tray = trayOf(w);
    if (w.p && configs[w.p.name]?.isGrid && !tray) {
      py += `\n    # ${w.base} is marked as a tray, but: ${trayProblem(configs[w.p.name], locs)}`;
    }
    if (tray) {
      py += `
    def move_to_${w.base}(self, well: Well_${w.base} = "A1", above_mm: float = 0.0, speed_factor: float = 1.0) -> None:
        """Move the tool in a straight line to a well of the ${w.base} tray (${tray.rows} rows x ${tray.cols} columns), above_mm over it."""
        pose = self.trays["${w.base}"].pose(well)
        self.arm.move_linear(offset(pose, dz=above_mm / 1000), speed_factor)
`;
    } else if (w.p && w.q) {
      py += `
    def move_to_${w.base}(self, linear: bool = False, speed_factor: float = 1.0) -> None:
        """Move to ${w.base}: a joint move to its taught joint angles, or with linear=True a straight-line move to its taught pose."""
        if linear:
            self.arm.move_linear(self.poses["${w.p.name}"], speed_factor)
        else:
            self.arm.move_joints(self.joints["${w.q.name}"], speed_factor)
`;
    } else if (w.p) {
      py += `
    def move_to_${w.base}(self, speed_factor: float = 1.0) -> None:
        """Move the tool in a straight line to ${w.base}."""
        self.arm.move_linear(self.poses["${w.p.name}"], speed_factor)
`;
    } else if (w.q) {
      py += `
    def move_to_${w.base}(self, speed_factor: float = 1.0) -> None:
        """Joint move to ${w.base}."""
        self.arm.move_joints(self.joints["${w.q.name}"], speed_factor)
`;
    }
  });

  py += `
    def disconnect(self) -> None:
        """Close the connections to the arm and the gripper."""
        self.arm.disconnect()
        if self.gripper is not None:
            self.gripper.disconnect()
`;
  return py;
};
