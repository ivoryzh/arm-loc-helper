// Where an instrument's moving parts are, on screen: for each instrument on the deck, each joint's
// drawn value and the value it is going to. It lives outside React state (the store keeps one in a
// ref, as it does the arm's view): the scene moves the joints every frame, and only a change of
// target tells the panels to draw again. Three things set targets: the inspector's sliders, a driver
// call played from its binding, and the live twin (the same calls made in IvoryOS, sent to this page
// by arm_loc_helper/next_plugin.py).
import type { DeckComponent, Project } from './deck';
import { bindingTargets, limitsOf, modelOf, type Binding, type CallArgs, type InstrumentModel } from './instruments';

export interface JointView { q: number; target: number }

/** What the plugin publishes (arm_loc_helper/twin.py, STATE_FORMAT): every instrument's joints, in full. */
export interface LiveCall { instrument: string; method: string; phase: 'start' | 'end'; args: Record<string, unknown>; error?: string; at: number }
export interface LiveInstrument { model: string; driver: string; joints: Record<string, number>; busy: string | null }
export interface LiveState { format: 'arm-loc-helper/twin@1'; instruments: Record<string, LiveInstrument>; last: LiveCall | null }

export interface TwinView {
  joints: Map<string, Record<string, JointView>>; // component id -> joint name -> where it is
  calls: Map<string, string>;                     // component id -> the last call played, as text
  live: { status: 'off' | 'connecting' | 'on'; state: LiveState | null };
  listeners: Set<() => void>;
  version: number;                                // goes up with every change the panels should show
}

export const newTwinView = (): TwinView => ({ joints: new Map(), calls: new Map(), live: { status: 'off', state: null }, listeners: new Set(), version: 0 });

export function notify(view: TwinView): void {
  view.version++;
  for (const fn of [...view.listeners]) fn();
}

/** An instrument's joints, each at its lower limit until something moves it. */
export function jointsOf(view: TwinView, id: string, model: InstrumentModel): Record<string, JointView> {
  let j = view.joints.get(id);
  if (!j) {
    j = {};
    view.joints.set(id, j);
  }
  for (const joint of model.joints) j[joint.name] ??= { q: joint.lower, target: joint.lower };
  return j;
}

/** Send joints to new values; `snap` puts them there at once (a page opened when the door is already open). */
export function setTargets(view: TwinView, id: string, model: InstrumentModel, targets: Record<string, number>, snap = false): void {
  const j = jointsOf(view, id, model);
  let changed = false;
  for (const joint of model.joints) {
    const t = targets[joint.name];
    if (typeof t !== 'number' || !Number.isFinite(t)) continue;
    const to = Math.min(joint.upper, Math.max(joint.lower, t));
    if (j[joint.name].target !== to || (snap && j[joint.name].q !== to)) changed = true;
    j[joint.name].target = to;
    if (snap) j[joint.name].q = to;
  }
  if (changed) notify(view);
}

/** One frame: each joint toward its target at the speed the URDF allows it. */
export function stepJoints(view: TwinView, id: string, model: InstrumentModel, dt: number): Record<string, JointView> {
  const j = jointsOf(view, id, model);
  for (const joint of model.joints) {
    const s = j[joint.name];
    const step = joint.velocity * Math.min(dt, 0.1);
    s.q = Math.abs(s.target - s.q) <= step ? s.target : s.q + Math.sign(s.target - s.q) * step;
  }
  return j;
}

/** How long the joints take to get from where they are drawn to `targets`. */
export function travelSeconds(view: TwinView, id: string, model: InstrumentModel, targets: Record<string, number>): number {
  const j = jointsOf(view, id, model);
  return Math.max(0, ...model.joints.filter((x) => x.name in targets).map((x) => Math.abs(targets[x.name] - j[x.name].q) / x.velocity));
}

const sleep = (seconds: number) => new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));

/**
 * Play one driver call on an instrument as its binding says: the moves of `on_start`, then, for a
 * call that moves something back, a pause while the instrument would be busy and the moves of
 * `on_end`. Resolves when the parts have arrived.
 */
export async function playCall(view: TwinView, id: string, model: InstrumentModel, binding: Binding, method: string, args: CallArgs,
  label: string, opts: { busy?: number; wait?: (seconds: number) => Promise<void> } = {}): Promise<void> {
  const wait = opts.wait ?? sleep;
  const limits = limitsOf(model);
  const start = bindingTargets(binding, limits, method, args, 'start');
  const end = bindingTargets(binding, limits, method, args, 'end');
  view.calls.set(id, `Call started: ${label}`);
  const seconds = travelSeconds(view, id, model, start);
  setTargets(view, id, model, start);
  notify(view);
  await wait(seconds);
  if (Object.keys(end).length) {
    await wait(opts.busy ?? 1.2); // the driver's call has not returned yet
    const back = travelSeconds(view, id, model, end);
    setTargets(view, id, model, end);
    await wait(back);
  }
  view.calls.set(id, `Call ended: ${label}`);
  notify(view);
}

/** The instruments on the deck that mirror the IvoryOS instrument `name` (driving `model`). */
export function mirrorsOf(p: Project, name: string, model: string): DeckComponent[] {
  const mine = p.components.filter((c) => c.kind === 'instrument' && c.model === model);
  const named = mine.filter((c) => c.twin === name);
  if (named.length) return named;
  return mine.filter((c) => !c.twin); // not told which: every one of that model follows
}

/** Take a state the plugin published: every mirrored instrument goes to the joints it reports. */
export function applyLive(view: TwinView, p: Project, state: LiveState, snap = false): void {
  view.live.state = state;
  for (const [name, inst] of Object.entries(state.instruments)) {
    const model = modelOf(inst.model);
    if (!model) continue;
    for (const c of mirrorsOf(p, name, inst.model)) {
      setTargets(view, c.id, model, inst.joints, snap);
      const last = state.last;
      if (last && last.instrument === name) {
        const shown = Object.entries(last.args).map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : v}`).join(', ');
        view.calls.set(c.id, `${last.error ? 'Call failed' : last.phase === 'start' ? 'Call started' : 'Call ended'}: ${name}.${last.method}(${shown})`);
      }
    }
  }
  notify(view);
}

export function isLiveState(v: unknown): v is LiveState {
  return !!v && typeof v === 'object' && (v as LiveState).format === 'arm-loc-helper/twin@1' && typeof (v as LiveState).instruments === 'object';
}
