// Instrument models: what is drawn for an instrument on the deck (a URDF with one OBJ per link,
// copied into public/instruments/<id>/ from sdl-instrument-models), what moves on it, where its named
// points are, and the driver bindings that say which joints a driver's methods move.
//
// The numbers here repeat the URDF's, so the deck's geometry needs nothing loaded;
// tests/instruments.test.ts checks them against the copied files. A model's frame has its origin on
// the bench at the point a robot works at, +x toward the operator, +z up, metres.
import type { Vec3 } from './mat4';

export interface ModelJoint {
  name: string;              // the URDF's joint name
  label: string;
  lower: number; upper: number;
  velocity: number;          // the URDF's limit: how fast the twin moves it
  unit: 'm' | 'rad';
  ends: [string, string];    // what being at lower and at upper is called
}

/** One way the arm can get to a named point. */
export interface FrameEntry {
  key: string;
  label: string;
  kind: 'station' | 'side_rack'; // the skill it is reached with: top-down, or side-load along `yaw`
  yaw: number;               // side-load: the way in, as an angle about the model's z (0 = along its +x)
  toolYaw: number;
  approach: number;
  needs?: Record<string, 'lower' | 'upper'>; // joints that must be there for this way in to be open
  blocked?: string;          // why this way in does not work on the real instrument, if it does not
}

export interface ModelFrame {
  name: string;              // the URDF's link name
  key: string;               // short, for ids: <instrument>_<key>
  short: string;             // short, for a location's name: "XPR balance pan"
  label: string;
  hint: string;
  xyz: Vec3;                 // in the model's frame, every joint at its lower limit
  movesWith?: string;        // the joint that carries it
  gripHeight: number;        // how far above the point the TCP grips what stands (hangs) there, to start with
  entries: FrameEntry[];     // the first is the one a new location gets
}

export interface InstrumentModel {
  id: string;
  label: string;
  short: string;             // what one on the deck is called to start with
  hint: string;
  source: string;            // where the files came from (public/instruments/<id>/SOURCE.md has the commit)
  urdf: string;              // under BASE_URL
  bindings: string[];        // under BASE_URL
  bounds: { min: Vec3; max: Vec3 }; // the whole model, joints at lower
  joints: ModelJoint[];
  frames: ModelFrame[];
  optional: { link: string; label: string; hint: string }[]; // links that may be left out of the drawing
  notes: string[];
}

const XPR_DOOR_ENDS: [string, string] = ['closed', 'open'];

export const INSTRUMENTS: Record<string, InstrumentModel> = {
  xpr_automatic: {
    id: 'xpr_automatic',
    label: 'XPR Automatic balance',
    short: 'XPR balance',
    hint: 'A Mettler Toledo XPR Automatic balance with the Q3 dosing module: its real shape, side doors that slide and a dosing module that lowers, and its pan as a place the arm can go.',
    source: 'sdl-instrument-models, instruments/xpr_automatic',
    urdf: 'instruments/xpr_automatic/urdf/xpr_automatic.urdf',
    bindings: ['instruments/xpr_automatic/bindings/mt_xpr_balance.MTXPRBalance.json'],
    bounds: { min: [-0.2555, -0.0975, 0], max: [0.231, 0.0975, 0.426] },
    joints: [
      { name: 'right_door_joint', label: 'Right door', lower: 0, upper: 0.16, velocity: 0.05, unit: 'm', ends: XPR_DOOR_ENDS },
      { name: 'left_door_joint', label: 'Left door', lower: 0, upper: 0.16, velocity: 0.05, unit: 'm', ends: XPR_DOOR_ENDS },
      { name: 'dosing_module_joint', label: 'Dosing module', lower: 0, upper: 0.15, velocity: 0.05, unit: 'm', ends: ['home', 'lowered'] },
    ],
    frames: [
      {
        name: 'pan_frame', key: 'pan', short: 'pan', label: 'Weighing pan', hint: 'The centre of the pan\'s top surface: where a vial stands.',
        xyz: [0, 0, 0.042], gripHeight: 0.03,
        entries: [
          { key: 'right_door', label: 'Through the right door', kind: 'side_rack', yaw: -90, toolYaw: 90, approach: 0.18, needs: { right_door_joint: 'upper' } },
          { key: 'left_door', label: 'Through the left door', kind: 'side_rack', yaw: 90, toolYaw: 90, approach: 0.18, needs: { left_door_joint: 'upper' } },
          { key: 'top', label: 'From above', kind: 'station', yaw: 0, toolYaw: 0, approach: 0.1,
            blocked: 'the dosing module and the draft shield\'s top panel are over the pan' },
        ],
      },
      {
        name: 'dosing_head_mount', key: 'head', short: 'head holder', label: 'Dosing head holder', hint: 'Where a dosing head hangs on the dosing module (with the module at home).',
        xyz: [0, 0, 0.285], movesWith: 'dosing_module_joint', gripHeight: 0.02,
        entries: [
          { key: 'front', label: 'From the front', kind: 'side_rack', yaw: 180, toolYaw: 90, approach: 0.12, needs: { dosing_module_joint: 'lower' } },
        ],
      },
    ],
    optional: [{ link: 'terminal', label: 'Terminal', hint: 'The touch screen, which stands in front of the balance on a cable and may be somewhere else on your bench.' }],
    notes: [
      'From the manuals: the envelope, the draft shield, the pan, the doors\' 160 mm travel, the dosing module and its 150 mm travel.',
      'Estimated from photographs: glass and top panel thickness, the holder\'s details.',
    ],
  },
};

export const modelOf = (id: string | undefined): InstrumentModel | undefined => (id ? INSTRUMENTS[id] : undefined);

// ------------------------------------------------------------------------------- driver bindings
//
// The format ("sdl-twin-binding/1") is sdl-instrument-models' (its README, "Driver bindings"). The
// same reading of it is in arm_loc_helper/twin.py, which the live twin uses; tests/instruments.test.ts
// runs both on the same calls.

export type JointSelector = string | { arg: string; values: Record<string, string | string[]> };
export type MoveTarget = 'lower' | 'upper' | number | { arg: string; scale: number; offset?: number };
export interface BindingMove { joint: JointSelector; to: MoveTarget }
export interface BindingMethod { on_start?: BindingMove[]; on_end?: BindingMove[] }

export interface Binding {
  format: 'sdl-twin-binding/1';
  instrument: string;
  urdf: string;
  driver: { pip_name: string; module?: string; class: string; hub_module_id?: number };
  notes?: string[];
  methods: Record<string, BindingMethod>;
}

export type JointLimits = Record<string, { lower: number; upper: number }>;
export type CallArgs = Record<string, unknown>;

export const limitsOf = (m: InstrumentModel): JointLimits =>
  Object.fromEntries(m.joints.map((j) => [j.name, { lower: j.lower, upper: j.upper }]));

/** An argument's value as a binding writes it: text as it is, true/false, whole numbers without a decimal point. */
export function argKey(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : null;
  return String(v);
}

/**
 * Where a call puts the joints: `phase` "start" as it begins, "end" as it returns. Joints the binding
 * does not name, a choice it does not list and a number that is not one are left alone; targets are
 * kept inside the joint's limits.
 */
export function bindingTargets(binding: Binding, limits: JointLimits, method: string, args: CallArgs, phase: 'start' | 'end'): Record<string, number> {
  const out: Record<string, number> = {};
  const moves = binding.methods[method]?.[phase === 'start' ? 'on_start' : 'on_end'] ?? [];
  for (const move of moves) {
    const sel = move.joint;
    let names: string[];
    if (typeof sel === 'string') names = [sel];
    else {
      const key = argKey(args[sel.arg]);
      const chosen = key === null ? undefined : sel.values[key];
      names = chosen === undefined ? [] : typeof chosen === 'string' ? [chosen] : [...chosen];
    }
    for (const name of names) {
      const limit = limits[name];
      if (!limit) continue;
      const to = move.to;
      let value: number;
      if (to === 'lower') value = limit.lower;
      else if (to === 'upper') value = limit.upper;
      else if (typeof to === 'number') value = to;
      else {
        const raw = args[to.arg];
        if (typeof raw !== 'number' && typeof raw !== 'string') continue;
        const n = Number(raw);
        if (raw === '' || !Number.isFinite(n)) continue;
        value = n * to.scale + (to.offset ?? 0);
      }
      out[name] = Math.min(limit.upper, Math.max(limit.lower, value));
    }
  }
  return out;
}

/** A bound method as something to press: one per choice of the argument that picks its joint. */
export interface BoundCall {
  method: string;
  args: CallArgs;
  valueArg?: string;         // an argument that is a number the person sets (a position)
  returns: boolean;          // it moves something back when the call ends
}

export function boundCalls(binding: Binding): BoundCall[] {
  const out: BoundCall[] = [];
  for (const [method, spec] of Object.entries(binding.methods)) {
    const moves = [...(spec.on_start ?? []), ...(spec.on_end ?? [])];
    const sel = moves.map((m) => m.joint).find((j): j is Exclude<JointSelector, string> => typeof j !== 'string');
    const value = moves.map((m) => m.to).find((t): t is Extract<MoveTarget, object> => typeof t === 'object');
    for (const choice of sel ? Object.keys(sel.values) : [null]) {
      const args: CallArgs = {};
      if (sel && choice !== null) args[sel.arg] = choice;
      out.push({ method, args, valueArg: value?.arg, returns: (spec.on_end ?? []).length > 0 });
    }
  }
  return out;
}

export function callLabel(call: BoundCall, value?: number): string {
  const args = { ...call.args, ...(call.valueArg ? { [call.valueArg]: value ?? 50 } : {}) };
  const shown = Object.entries(args).map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : v}`).join(', ');
  return `${call.method}(${shown || (call.returns ? '…' : '')})`;
}
