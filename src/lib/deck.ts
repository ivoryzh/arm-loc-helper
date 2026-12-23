// The deck being edited: the arm, its gripper, the components on the bench and the safe points
// between them. Lengths in metres, angles in degrees, in the robot's base frame (z up), the frame
// the teach pendant and URScript use. A component is placed by its first slot's grip point: where
// the TCP is when it holds the item in slot 0.
//
// Every component has a skill, the way the arm goes in and out of its slots:
//   top_down  the tool points straight down; approach straight above the slot (trays, plates,
//             balances, cappers: 99% of lab pick-and-place)
//   side_load the tool points horizontally along the component's insertion axis (+x of the
//             component); approach straight back out along it (a slide or plate rack with rails
//             parallel to the bench, an incubator hotel, a drawer)
//
// An instrument is drawn from a model (instruments.ts) standing at x, y, z, and has no slots of its
// own. The places the arm goes to on it are components too: a station or a one-slot side rack with
// an `anchor`, which rides on one of the model's named points (resolveAnchors keeps its x, y, z and
// yaw there), so one instrument can offer several named locations, each with its own way in.
import { chain, fromAxisAngle, invertRigid, multiply, rotY, rotZ, toAxisAngle, translate, type Mat4, type Vec3 } from './mat4';
import type { Joints } from './kinematics';
import type { RobotModelId } from './robots';
import { INSTRUMENTS, modelOf, type FrameEntry, type ModelFrame } from './instruments';
import { TOOLS, gripFrame, mountTcp, type ToolId } from './tools';

export type ComponentKind = 'tray' | 'station' | 'side_rack' | 'block' | 'instrument';
export type Skill = 'top_down' | 'side_load';
export type GripperType = 'robotiq' | 'digital_out' | 'none';

/** A location that rides on an instrument's named point. */
export interface Anchor {
  to: string;                // the instrument component's id
  frame: string;             // the model's named point (a link of its URDF)
  yaw: number;               // the location's turn about z, relative to the instrument
}

export interface DeckComponent {
  id: string;                // a Python identifier, unique on the deck
  label: string;
  kind: ComponentKind;
  x: number; y: number; z: number; // slot 0's grip point (block: centre of its footprint, z unused; instrument: its model's origin)
  yaw: number;               // turn of the whole component about the base z axis
  rows: number;              // tray: along local y; side rack: levels along z
  cols: number;              // tray: along local x; side rack: along local y
  colPitch: number;
  rowPitch: number;
  approach: number;          // from the slot out to the approach point
  toolYaw: number;           // the gripper's turn about its own axis, relative to the component
  safePoint: string;         // the safe point it is entered from
  size: Vec3;                // body: [along local x, along local y, height]
  gripHeight: number;        // how far above the body's top (into the item) the TCP grips
  taught?: Vec3;             // an orientation from the pendant (axis-angle, rad), kept for every slot
  taughtFrom?: string;       // the waypoint it came from
  color: string;
  openTo: number;            // how far the gripper opens here, % of its stroke: before a pick, and to let go
  filled: boolean;           // slots hold an item at the start of a motion preview
  model?: string;            // instrument: the model drawn for it (INSTRUMENTS)
  hide?: string[];           // instrument: links of the model left out of the drawing
  twin?: string;             // instrument: the IvoryOS instrument it mirrors, when the deck has more than one of its kind
  anchor?: Anchor;           // station, side rack: it rides on an instrument's named point
}

export interface SafePointDef {
  id: string;
  label: string;
  x: number; y: number; z: number;
  heading: number;           // the tool points down with its x axis this way (deg about z)
  q?: Joints;                // taught joints (from a .script q[...] waypoint): used as they are
  taughtFrom?: string;
  links: string[];           // the safe points the arm may go to straight from here
}

export interface Waypoint {   // a named point read from a .script file
  name: string;
  pose?: number[];           // p[x, y, z, rx, ry, rz]
  q?: Joints;                // joints
}

export interface ScriptInfo {
  fileName: string;
  sequence: { move: string; target: string }[];
  tcp?: number[];
}

export interface MotionConfig {
  joint_speed: number; joint_accel: number; linear_speed: number; linear_accel: number; approach_speed: number;
}

export interface GripperConfig {
  type: GripperType;                 // how it is driven
  model: ToolId;                     // what is on the flange (drawing only; the TCP is robot.tcp)
  fingerAxis: 'x' | 'y';             // the TCP axis the fingers open along (drawing only)
  speed: number; force: number;      // robotiq 0-255
  pin: number; tool: boolean; closeLevel: boolean; // digital_out
}

export interface Project {
  version: 1;
  name: string;
  className: string;
  robot: { model: RobotModelId; tcp: number[]; payload: number };
  benchZ: number;
  gripper: GripperConfig;
  motion: MotionConfig;
  home: string;
  components: DeckComponent[];
  safePoints: SafePointDef[];
  waypoints: Waypoint[];
  script?: ScriptInfo;
}

export const SKILL: Record<ComponentKind, Skill | null> = {
  tray: 'top_down', station: 'top_down', side_rack: 'side_load', block: null, instrument: null,
};

export const SKILL_LABEL: Record<Skill, string> = {
  top_down: 'Top-down: tool straight down, in and out vertically',
  side_load: 'Side-load: tool horizontal, in and out along the rack axis',
};

export const DEFAULT_MOTION: MotionConfig = {
  joint_speed: 0.6, joint_accel: 0.8, linear_speed: 0.15, linear_accel: 0.5, approach_speed: 0.04,
};

export const DEFAULT_GRIPPER: GripperConfig = { type: 'robotiq', model: 'hand_e', fingerAxis: 'x', speed: 255, force: 100, pin: 0, tool: false, closeLevel: true };

const deg = (d: number) => (d * Math.PI) / 180;

// ----------------------------------------------------------------------------- the component catalog

export interface CatalogEntry {
  key: string;
  label: string;
  hint: string;
  make: () => Omit<DeckComponent, 'id' | 'x' | 'y' | 'z' | 'safePoint'> & { z: number };
}

export const CATALOG: CatalogEntry[] = [
  {
    key: 'vial_tray', label: 'Vial tray', hint: 'A flat grid, rows × columns, picked from above.',
    make: () => ({ label: 'Vial tray', kind: 'tray', yaw: 0, rows: 2, cols: 4, colPitch: 0.03, rowPitch: 0.03, approach: 0.08,
      toolYaw: 0, size: [0.15, 0.09, 0.04], gripHeight: 0.03, openTo: 100, color: '#64748b', filled: true, z: 0.07 }),
  },
  {
    key: 'well_plate', label: 'Well plate', hint: 'One SBS plate position, gripped on the long sides.',
    make: () => ({ label: 'Plate nest', kind: 'station', yaw: 0, rows: 1, cols: 1, colPitch: 0.03, rowPitch: 0.03, approach: 0.06,
      toolYaw: 90, size: [0.1278, 0.0855, 0.02], gripHeight: 0.008, openTo: 100, color: '#0ea5e9', filled: true, z: 0.028 }),
  },
  {
    key: 'station', label: 'Station', hint: 'One position reached from above: a balance, capper or stirrer.',
    make: () => ({ label: 'Balance', kind: 'station', yaw: 0, rows: 1, cols: 1, colPitch: 0.03, rowPitch: 0.03, approach: 0.1,
      toolYaw: 0, size: [0.2, 0.3, 0.1], gripHeight: 0.03, openTo: 100, color: '#a16207', filled: false, z: 0.13 }),
  },
  {
    key: 'side_rack', label: 'Side rack', hint: 'A vertical grid, rows × columns, loaded sideways from the side it faces.',
    make: () => ({ label: 'Side rack', kind: 'side_rack', yaw: 0, rows: 3, cols: 2, colPitch: 0.04, rowPitch: 0.04, approach: 0.1,
      toolYaw: 0, size: [0.06, 0.06, 0.12], gripHeight: 0.02, openTo: 100, color: '#7c3aed', filled: true, z: 0.05 }),
  },
  {
    key: 'block', label: 'Instrument', hint: 'A box the arm must keep clear of. No slots.',
    make: () => ({ label: 'Instrument', kind: 'block', yaw: 0, rows: 1, cols: 1, colPitch: 0, rowPitch: 0, approach: 0,
      toolYaw: 0, size: [0.3, 0.3, 0.35], gripHeight: 0, openTo: 100, color: '#475569', filled: false, z: 0 }),
  },
  ...Object.values(INSTRUMENTS).map((m): CatalogEntry => ({
    key: m.id, label: m.short, hint: m.hint,
    make: () => ({ label: m.short, kind: 'instrument', model: m.id, yaw: 0, rows: 1, cols: 1, colPitch: 0, rowPitch: 0, approach: 0,
      toolYaw: 0, size: [m.bounds.max[0] - m.bounds.min[0], m.bounds.max[1] - m.bounds.min[1], m.bounds.max[2]], gripHeight: 0,
      openTo: 100, color: '#e5e7eb', filled: false, z: 0 }),
  })),
];

// ------------------------------------------------------------------------------------------ names

/** A Python identifier from a label ("Vial tray 2" -> vial_tray_2). */
export function slug(label: string): string {
  const s = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[0-9]/.test(s) ? `_${s}` : s || 'item';
}

/** `base`, or base_2, base_3 ... whichever is not taken. */
export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
}

export const allIds = (p: Project) => [...p.components.map((c) => c.id), ...p.safePoints.map((s) => s.id)];

/** A class name from the deck name ("Colour match deck" -> ColourMatchDeckArm). */
export function className(name: string): string {
  const words = name.replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  let s = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('') || 'Deck';
  if (/^[0-9]/.test(s)) s = `Deck${s}`;
  return s.endsWith('Arm') ? s : `${s}Arm`;
}

// --------------------------------------------------------------------------------------- geometry

export const skillOf = (c: DeckComponent): Skill | null => SKILL[c.kind];
export const slotCount = (c: DeckComponent) => (!SKILL[c.kind] ? 0 : c.kind === 'station' ? 1 : c.rows * c.cols);

/** Where slot `i` is relative to slot 0, in the component's own frame. Row-major: index = row * cols + col. */
export function slotOffset(c: DeckComponent, i: number): Vec3 {
  if (c.kind === 'station') return [0, 0, 0];
  const col = i % c.cols, row = Math.floor(i / c.cols);
  if (c.kind === 'side_rack') return [0, col * c.colPitch, row * c.rowPitch];
  return [col * c.colPitch, row * c.rowPitch, 0];
}

/** The frame the deck's tool grips in, as seen from its TCP (see gripFrame): the identity, but for pin fingers. */
export const gripOf = (p: Project): Mat4 => gripFrame(p.robot.tcp, TOOLS[p.gripper.model]);

/** A TCP pose's grip frame: what the tool holds, and which way it goes into it. */
export const gripPose = (tcp: Mat4, p: Project): Mat4 => multiply(tcp, gripOf(p));

/** The ideal orientation of the tool's grip frame for the component's skill. */
export function skillRotation(c: DeckComponent): Mat4 {
  if (skillOf(c) === 'side_load') {
    // tool z along the insertion axis (+x of the component), tool x pointing down at toolYaw 0
    return chain(rotZ(deg(c.yaw)), rotY(Math.PI / 2), rotZ(deg(c.toolYaw)));
  }
  return chain(rotZ(deg(c.yaw + c.toolYaw)), [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]); // rotX(pi)
}

/** The TCP's orientation at the component's slots: the taught one, or the one that grips as its skill says. */
export function slotRotation(c: DeckComponent, p: Project): Mat4 {
  return c.taught ? fromAxisAngle(...c.taught) : multiply(skillRotation(c), invertRigid(gripOf(p)));
}

/** The TCP pose (matrix) at slot `i`. */
export function slotMatrix(c: DeckComponent, i: number, p: Project): Mat4 {
  const [ox, oy, oz] = slotOffset(c, i);
  const a = deg(c.yaw), ca = Math.cos(a), sa = Math.sin(a);
  const m = slotRotation(c, p);
  m[3] = c.x + ca * ox - sa * oy;
  m[7] = c.y + sa * ox + ca * oy;
  m[11] = c.z + oz;
  return m;
}

/** From the slot to its approach point, in the base frame. */
export function approachVector(c: DeckComponent): Vec3 {
  if (skillOf(c) === 'side_load') {
    const a = deg(c.yaw);
    return [-Math.cos(a) * c.approach, -Math.sin(a) * c.approach, 0];
  }
  return [0, 0, c.approach];
}

export function approachMatrix(c: DeckComponent, i: number, p: Project): Mat4 {
  const m = slotMatrix(c, i, p);
  const v = approachVector(c);
  m[3] += v[0];
  m[7] += v[1];
  m[11] += v[2];
  return m;
}

/** Degrees between the taught orientation and the skill's ideal one (0 when not taught). */
export function tiltFromSkill(c: DeckComponent, p: Project): number {
  if (!c.taught) return 0;
  const a = gripPose(fromAxisAngle(...c.taught), p), b = skillRotation(c);
  // compare the axes the tool grips along: what matters is which way it goes into the item
  const dot = a[2] * b[2] + a[6] * b[6] + a[10] * b[10];
  return (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
}

/** The yaw (deg) that lines a component up with a taught orientation of the tool's grip frame. */
export function yawFromOrientation(kind: ComponentKind, rotation: Mat4, toolYaw: number): number {
  if (SKILL[kind] === 'side_load') {
    // the insertion axis is the tool z, flattened onto the bench
    return (Math.atan2(rotation[6], rotation[2]) * 180) / Math.PI;
  }
  // top-down: the tool x heading, less the gripper's own turn
  return (Math.atan2(rotation[4], rotation[0]) * 180) / Math.PI - toolYaw;
}

/** The TCP at a safe point that was not taught: the tool gripping straight down, as over a tray. */
export function safePointMatrix(s: SafePointDef, p: Project): Mat4 {
  return chain(translate(s.x, s.y, s.z), rotZ(deg(s.heading)), [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1], invertRigid(gripOf(p)));
}

/** A matrix as a URScript pose [x, y, z, rx, ry, rz]. */
export function poseOf(m: Mat4): number[] {
  return [m[3], m[7], m[11], ...toAxisAngle(m)];
}

// ---------------------------------------------------------------------------------------- defaults

export function emptyProject(): Project {
  return {
    version: 1,
    name: 'My deck',
    className: 'MyDeckArm',
    robot: { model: 'UR5e', tcp: mountTcp(TOOLS[DEFAULT_GRIPPER.model], 'straight'), payload: 1 },
    benchZ: 0,
    gripper: { ...DEFAULT_GRIPPER },
    motion: { ...DEFAULT_MOTION },
    home: 'home',
    components: [],
    safePoints: [{ id: 'home', label: 'Home', x: 0.0, y: 0.35, z: 0.45, heading: 0, links: [] }],
    waypoints: [],
  };
}

/** A component from the catalog at a spot on the bench, entered from the nearest safe point. */
export function makeComponent(entry: CatalogEntry, p: Project, x: number, y: number): DeckComponent {
  const { z, ...rest } = entry.make();
  const id = uniqueId(slug(rest.label), allIds(p));
  return { ...rest, id, label: id === slug(rest.label) ? rest.label : `${rest.label} ${id.split('_').pop()}`,
    x, y, z: p.benchZ + z, safePoint: nearestSafePoint(p, x, y, p.benchZ + z) ?? p.home };
}

export function nearestSafePoint(p: Project, x: number, y: number, z: number): string | null {
  let best: string | null = null, bestD = Infinity;
  for (const s of p.safePoints) {
    const d = Math.hypot(s.x - x, s.y - y, s.z - z);
    if (d < bestD) { bestD = d; best = s.id; }
  }
  return best;
}

/** A new safe point at (x, y), linked to every safe point there is, at the height of home. */
export function makeSafePoint(p: Project, x: number, y: number): SafePointDef {
  const id = uniqueId('safe', allIds(p));
  const home = p.safePoints.find((s) => s.id === p.home);
  // heading 0 everywhere keeps the wrist from spinning between safe points
  return { id, label: id === 'safe' ? 'Safe' : `Safe ${id.split('_').pop()}`, x, y, z: home?.z ?? p.benchZ + 0.4, heading: 0,
    links: p.safePoints.map((s) => s.id) };
}

/** Safe points linked either way, as the runtime reads them. */
export function linksOf(p: Project): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>(p.safePoints.map((s) => [s.id, new Set<string>()]));
  for (const s of p.safePoints) for (const t of s.links) {
    if (t !== s.id && m.has(t)) { m.get(s.id)!.add(t); m.get(t)!.add(s.id); }
  }
  return m;
}

// ------------------------------------------------------------------- locations on an instrument

const r6 = (v: number) => Math.round(v * 1e6) / 1e6 || 0;

/** The model's named point an anchored location rides on, with the instrument it belongs to. */
export function anchorOf(c: DeckComponent, p: Project): { host: DeckComponent; frame: ModelFrame } | null {
  if (!c.anchor) return null;
  const host = p.components.find((h) => h.id === c.anchor!.to && h.kind === 'instrument');
  const frame = modelOf(host?.model)?.frames.find((f) => f.name === c.anchor!.frame);
  return host && frame ? { host, frame } : null;
}

/** The way in an anchored location uses, if it is one of its point's own. */
export function entryOf(c: DeckComponent, frame: ModelFrame): FrameEntry | undefined {
  return frame.entries.find((e) => e.kind === c.kind && (e.kind === 'station' || e.yaw === c.anchor?.yaw));
}

/**
 * Every anchored location put where its instrument's named point is: the point (the model's joints
 * at their lower limits) turned and moved with the instrument, the grip point `gripHeight` above it.
 * One whose instrument is gone stays where it was, as an ordinary location. The store runs this on
 * every change, so nothing else has to know that some positions are derived.
 */
export function resolveAnchors(p: Project): Project {
  let changed = false;
  const components = p.components.map((c) => {
    if (!c.anchor) return c;
    const at = anchorOf(c, p);
    if (!at) {
      changed = true;
      const { anchor: _gone, ...free } = c;
      return free;
    }
    const { host, frame } = at;
    const a = deg(host.yaw), ca = Math.cos(a), sa = Math.sin(a);
    const x = r6(host.x + ca * frame.xyz[0] - sa * frame.xyz[1]);
    const y = r6(host.y + sa * frame.xyz[0] + ca * frame.xyz[1]);
    const z = r6(host.z + frame.xyz[2] + c.gripHeight);
    const yaw = r6(((((host.yaw + c.anchor.yaw + 180) % 360) + 360) % 360) - 180);
    if (x === c.x && y === c.y && z === c.z && yaw === c.yaw) return c;
    changed = true;
    return { ...c, x, y, z, yaw };
  });
  return changed ? { ...p, components } : p;
}

/** The way in to `frame` that faces the robot (the base frame's origin), of those that are open on the real instrument. */
export function entryFacingRobot(host: DeckComponent, frame: ModelFrame): FrameEntry {
  const open = frame.entries.filter((e) => !e.blocked);
  const sides = open.filter((e) => e.kind === 'side_rack');
  if (!sides.length) return open[0] ?? frame.entries[0];
  const toRobot = Math.atan2(-host.y, -host.x);
  // a side-load entry goes in along its yaw, so it is come at from the opposite side
  const facing = (e: FrameEntry) => Math.cos(deg(host.yaw + e.yaw) + Math.PI - toRobot);
  return sides.reduce((best, e) => (facing(e) > facing(best) + 1e-9 ? e : best));
}

/** A location on an instrument's named point, reached by `entry` (resolveAnchors places it). */
export function makeAnchored(p: Project, host: DeckComponent, frame: ModelFrame, entry: FrameEntry): DeckComponent {
  const id = uniqueId(slug(`${host.id}_${frame.key}`), allIds(p));
  const side = entry.kind === 'side_rack';
  const c: DeckComponent = {
    id, label: `${host.label} ${frame.short}`, kind: entry.kind, x: host.x, y: host.y, z: host.z, yaw: host.yaw,
    rows: 1, cols: 1, colPitch: 0.03, rowPitch: 0.03, approach: entry.approach, toolYaw: entry.toolYaw, safePoint: p.home,
    size: side ? [0.02, 0.02, 0.02] : [0.04, 0.04, 0.02], gripHeight: frame.gripHeight, color: '#94a3b8', openTo: 100, filled: false,
    anchor: { to: host.id, frame: frame.name, yaw: side ? entry.yaw : 0 },
  };
  const placed = resolveAnchors({ ...p, components: [...p.components, c] }).components.find((x) => x.id === id)!;
  // entered from the safe point nearest its approach point
  const out = approachVector(placed);
  return { ...placed, safePoint: nearestSafePoint(p, placed.x + out[0], placed.y + out[1], placed.z + out[2]) ?? p.home };
}

/** A location turned to another of its point's ways in. */
export function withEntry(c: DeckComponent, entry: FrameEntry): DeckComponent {
  if (!c.anchor) return c;
  return { ...c, kind: entry.kind, toolYaw: entry.toolYaw, approach: entry.approach, taught: undefined, taughtFrom: undefined,
    anchor: { ...c.anchor, yaw: entry.kind === 'side_rack' ? entry.yaw : 0 } };
}

/** The locations that ride on an instrument. */
export const anchoredTo = (p: Project, id: string) => p.components.filter((c) => c.anchor?.to === id);


/** The deck without a component and, for an instrument, without the locations that ride on it. */
export function removeComponent(p: Project, id: string): Project {
  return { ...p, components: p.components.filter((c) => c.id !== id && c.anchor?.to !== id) };
}
