import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkProject } from '../src/lib/checks';
import {
  CATALOG, anchoredTo, approachMatrix, entryFacingRobot, makeAnchored, makeComponent, removeComponent, resolveAnchors, slotCount, slotMatrix, withEntry,
  type Project,
} from '../src/lib/deck';
import { demoProject } from '../src/lib/demo';
import { INSTRUMENTS, bindingTargets, boundCalls, callLabel, limitsOf, type Binding } from '../src/lib/instruments';
import { buildTrajectory } from '../src/lib/motion';
import { plan } from '../src/lib/planner';
import { exportDeck, safePointJoints } from '../src/lib/runtimeDeck';
import { normalizeProject } from '../src/lib/storage';
import { applyLive, jointsOf, newTwinView, playCall, stepJoints, type LiveState } from '../src/lib/twin';

const XPR = INSTRUMENTS.xpr_automatic;
const file = (path: string) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const BINDING = JSON.parse(file(XPR.bindings[0])) as Binding;
const attr = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1];
const xyz = (s: string | undefined) => (s ?? '0 0 0').trim().split(/\s+/).map(Number);

/** The URDF's joints: name -> parent, child, origin, type, limits. */
function urdfJoints(text: string) {
  return [...text.matchAll(/<joint name="([^"]+)" type="([^"]+)">([\s\S]*?)<\/joint>/g)].map(([, name, type, body]) => ({
    name, type,
    parent: attr(/<parent[^>]*>/.exec(body)![0], 'link')!,
    child: attr(/<child[^>]*>/.exec(body)![0], 'link')!,
    origin: xyz(attr(/<origin[^>]*>/.exec(body)?.[0] ?? '', 'xyz')),
    lower: Number(attr(/<limit[^>]*>/.exec(body)?.[0] ?? '', 'lower')),
    upper: Number(attr(/<limit[^>]*>/.exec(body)?.[0] ?? '', 'upper')),
    velocity: Number(attr(/<limit[^>]*>/.exec(body)?.[0] ?? '', 'velocity')),
  }));
}

describe('the XPR balance model', () => {
  const joints = urdfJoints(file(XPR.urdf));
  const place = (link: string): { at: number[]; via: string[] } => {
    const j = joints.find((x) => x.child === link);
    if (!j) return { at: [0, 0, 0], via: [] };
    const up = place(j.parent);
    return { at: up.at.map((v, i) => v + j.origin[i]), via: j.type === 'fixed' ? up.via : [...up.via, j.name] };
  };

  it('repeats the joints of the copied URDF', () => {
    const moving = joints.filter((j) => j.type !== 'fixed');
    expect(XPR.joints.map((j) => j.name).sort()).toEqual(moving.map((j) => j.name).sort());
    for (const j of XPR.joints) {
      const u = moving.find((x) => x.name === j.name)!;
      expect([j.lower, j.upper, j.velocity]).toEqual([u.lower, u.upper, u.velocity]);
      expect(u.type).toBe(j.unit === 'm' ? 'prismatic' : 'revolute');
    }
  });

  it('has its named points where the URDF has them, and knows which joint carries them', () => {
    for (const f of XPR.frames) {
      const { at, via } = place(f.name);
      at.forEach((v, i) => expect(f.xyz[i]).toBeCloseTo(v, 9));
      expect(via).toEqual(f.movesWith ? [f.movesWith] : []);
      for (const e of f.entries) for (const joint of Object.keys(e.needs ?? {})) expect(XPR.joints.some((j) => j.name === joint)).toBe(true);
    }
    for (const o of XPR.optional) expect(joints.some((j) => j.child === o.link)).toBe(true);
  });

  it('is as big as its meshes', () => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const [, link] of file(XPR.urdf).matchAll(/filename="\.\.\/meshes\/([^"]+)\.obj"/g)) {
      const { at } = place(link);
      for (const [, x, y, z] of file(`instruments/xpr_automatic/meshes/${link}.obj`).matchAll(/^v (\S+) (\S+) (\S+)/gm)) {
        [x, y, z].forEach((v, i) => {
          min[i] = Math.min(min[i], Number(v) + at[i]);
          max[i] = Math.max(max[i], Number(v) + at[i]);
        });
      }
    }
    min.forEach((v, i) => expect(XPR.bounds.min[i]).toBeCloseTo(v, 3));
    max.forEach((v, i) => expect(XPR.bounds.max[i]).toBeCloseTo(v, 3));
  });
});

describe('driver bindings', () => {
  const limits = limitsOf(XPR);
  const cases: { method: string; args: Record<string, unknown>; phase: 'start' | 'end' }[] = [
    { method: 'open_door', args: { door: 'LeftOuter' }, phase: 'start' },
    { method: 'open_door', args: { door: 'RightOuter' }, phase: 'start' },
    { method: 'open_door', args: { door: 'LeftInner' }, phase: 'start' },
    { method: 'open_door', args: {}, phase: 'start' },
    { method: 'open_door', args: { door: 'LeftOuter' }, phase: 'end' },
    { method: 'close_door', args: { door: 'RightOuter' }, phase: 'start' },
    { method: 'set_door_position', args: { door: 'LeftOuter', position: 50 }, phase: 'start' },
    { method: 'set_door_position', args: { door: 'RightOuter', position: 33.3 }, phase: 'start' },
    { method: 'set_door_position', args: { door: 'RightOuter', position: '12.5' }, phase: 'start' },
    { method: 'set_door_position', args: { door: 'RightOuter', position: 250 }, phase: 'start' },
    { method: 'set_door_position', args: { door: 'RightOuter', position: -5 }, phase: 'start' },
    { method: 'set_door_position', args: { door: 'RightOuter', position: null }, phase: 'start' },
    { method: 'set_door_position', args: { door: 'RightOuter', position: 'half' }, phase: 'start' },
    { method: 'set_door_position', args: { door: 'RightOuter', position: true }, phase: 'start' },
    { method: 'start_automated_dosing', args: { substance_name: 'x' }, phase: 'start' },
    { method: 'start_automated_dosing', args: {}, phase: 'end' },
    { method: 'smart_automated_dosing', args: {}, phase: 'start' },
    { method: 'weigh', args: {}, phase: 'start' },
  ];

  it('moves the joints the binding names', () => {
    expect(bindingTargets(BINDING, limits, 'open_door', { door: 'LeftOuter' }, 'start')).toEqual({ left_door_joint: 0.16 });
    expect(bindingTargets(BINDING, limits, 'close_door', { door: 'RightOuter' }, 'start')).toEqual({ right_door_joint: 0 });
    expect(bindingTargets(BINDING, limits, 'set_door_position', { door: 'LeftOuter', position: 250 }, 'start')).toEqual({ left_door_joint: 0.16 });
    expect(bindingTargets(BINDING, limits, 'start_automated_dosing', {}, 'start')).toEqual({ dosing_module_joint: 0.15 });
    expect(bindingTargets(BINDING, limits, 'start_automated_dosing', {}, 'end')).toEqual({ dosing_module_joint: 0 });
    expect(bindingTargets(BINDING, limits, 'weigh', {}, 'start')).toEqual({});
  });

  it('reads a binding as arm_loc_helper/twin.py does', () => {
    const script = [
      'import json, sys',
      'from arm_loc_helper import twin',
      'model = twin.load_models("public/instruments")["xpr_automatic"]',
      'binding = model.bindings[0]',
      'cases = json.loads(sys.stdin.read())',
      'print(json.dumps([twin.targets(binding, model.limits(binding), c["method"], c["args"], c["phase"]) for c in cases]))',
    ].join('\n');
    const run = spawnSync('python3', ['-c', script], { input: JSON.stringify(cases), encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(cases.map((c) => bindingTargets(BINDING, limits, c.method, c.args, c.phase)));
  });

  it('offers each bound method as a call to play', () => {
    const labels = boundCalls(BINDING).map((c) => callLabel(c));
    expect(labels).toContain('open_door(door="LeftOuter")');
    expect(labels).toContain('close_door(door="RightOuter")');
    expect(labels).toContain('set_door_position(door="LeftOuter", position=50)');
    expect(labels).toContain('start_automated_dosing(…)');
  });

  it('plays a call: out when it starts, back when it ends', async () => {
    const view = newTwinView();
    const waits: number[] = [];
    const seen: number[] = [];
    const wait = async (s: number) => {
      waits.push(s);
      seen.push(jointsOf(view, 'b', XPR).dosing_module_joint.target);
      stepJoints(view, 'b', XPR, 0.1); // a frame goes by
      for (let i = 0; i < 100; i++) stepJoints(view, 'b', XPR, 0.1);
    };
    await playCall(view, 'b', XPR, BINDING, 'start_automated_dosing', {}, 'start_automated_dosing(…)', { wait, busy: 1 });
    expect(seen).toEqual([0.15, 0.15, 0]);
    expect(waits[0]).toBeCloseTo(3, 9); // 150 mm at the URDF's 50 mm/s
    expect(waits[1]).toBe(1);
    expect(waits[2]).toBeCloseTo(3, 9);
    expect(jointsOf(view, 'b', XPR).dosing_module_joint.q).toBe(0);
    expect(view.calls.get('b')).toBe('Call ended: start_automated_dosing(…)');
    await playCall(view, 'b', XPR, BINDING, 'open_door', { door: 'LeftOuter' }, 'open_door', { wait });
    expect(jointsOf(view, 'b', XPR).left_door_joint).toEqual({ q: 0.16, target: 0.16 });
  });

  it('moves at the speed the URDF allows', () => {
    const view = newTwinView();
    jointsOf(view, 'b', XPR).right_door_joint.target = 0.16;
    expect(stepJoints(view, 'b', XPR, 0.1).right_door_joint.q).toBeCloseTo(0.005, 12);
    for (let i = 0; i < 40; i++) stepJoints(view, 'b', XPR, 0.1);
    expect(jointsOf(view, 'b', XPR).right_door_joint.q).toBe(0.16);
  });
});

describe('an instrument on the deck', () => {
  const entry = CATALOG.find((e) => e.key === 'xpr_automatic')!;

  it('is in the catalog, and its pan is a location that follows it', () => {
    let p = demoProject();
    p = { ...p, components: p.components.filter((c) => !c.id.startsWith('xpr')) };
    const xpr = { ...makeComponent(entry, p, 0.1, 0.5), id: 'scale' };
    expect(xpr.kind).toBe('instrument');
    expect(slotCount(xpr)).toBe(0);
    p = { ...p, components: [...p.components, xpr] };
    const pan = makeAnchored(p, xpr, XPR.frames[0], XPR.frames[0].entries.find((e) => e.key === 'top')!);
    expect(pan.id).toBe('scale_pan');
    expect([pan.x, pan.y, pan.z]).toEqual([0.1, 0.5, 0.072]);
    p = { ...p, components: [...p.components, pan] };

    // turn and move the instrument: the pan's location goes with it (here the pan is on the model's z axis)
    const moved = resolveAnchors({ ...p, components: p.components.map((c) => (c.id === 'scale' ? { ...c, x: 0.2, y: 0.4, z: 0.01, yaw: 90 } : c)) });
    const there = moved.components.find((c) => c.id === 'scale_pan')!;
    expect([there.x, there.y, there.z, there.yaw]).toEqual([0.2, 0.4, 0.082, 90]);
    expect(resolveAnchors(moved)).toBe(moved); // nothing to do: the same object

    // a point off the axis turns about it
    const head = { ...there, id: 'scale_off', anchor: { ...there.anchor!, frame: 'pan_frame' }, gripHeight: 0 };
    const off = resolveAnchors({ ...moved, components: [...moved.components.map((c) => (c.id === 'scale' ? { ...c, model: 'xpr_automatic' } : c)), head] });
    expect(off.components.find((c) => c.id === 'scale_off')!.z).toBeCloseTo(0.052, 9);

    // without its instrument a location stays where it was; deleting the instrument takes its locations too
    const orphan = resolveAnchors({ ...moved, components: moved.components.filter((c) => c.id !== 'scale') });
    const left = orphan.components.find((c) => c.id === 'scale_pan')!;
    expect([left.x, left.y, 'anchor' in left]).toEqual([0.2, 0.4, false]);
    expect(removeComponent(moved, 'scale').components.some((c) => c.id.startsWith('scale'))).toBe(false);
  });

  it('goes in through the door that faces the arm', () => {
    const p = demoProject();
    const xpr = p.components.find((c) => c.id === 'xpr_balance')!; // at y > 0, turned 0: its left door (-y) faces the arm
    expect(entryFacingRobot(xpr, XPR.frames[0]).key).toBe('left_door');
    expect(entryFacingRobot({ ...xpr, yaw: 180 }, XPR.frames[0]).key).toBe('right_door');
    const pan = p.components.find((c) => c.id === 'xpr_balance_pan')!;
    const s = slotMatrix(pan, 0, p), a = approachMatrix(pan, 0, p);
    expect([s[3], s[7], s[11]].map((v) => +v.toFixed(6))).toEqual([-0.2, 0.5, 0.072]);
    expect([s[2], s[6], s[10]].map((v) => +v.toFixed(9))).toEqual([0, 1, 0]); // the tool points in along +y
    expect([a[3], a[7], a[11]].map((v) => +v.toFixed(6))).toEqual([-0.2, 0.32, 0.072]); // out through the door, 97 mm clear of it
    // fingers open across the way in and level with the bench: a vial standing on the pan is held by its sides
    expect(Math.abs(s[8])).toBeLessThan(1e-9);
  });

  it('exports its points as locations, and the arm can be planned there and back', () => {
    const p = demoProject();
    const deck = exportDeck(p);
    expect(Object.keys(deck.locations)).toEqual(['vial_tray', 'balance', 'capper', 'slide_rack', 'xpr_balance_pan']);
    expect(deck.locations.xpr_balance_pan).toMatchObject({ kind: 'side_rack', skill: 'side_load', safe_point: 'right', grid: { rows: 1, cols: 1 } });
    const steps = plan(deck, 'transfer', { kind: 'safe', name: 'home' }, 'slide_rack', 0, 'xpr_balance_pan', 0);
    const home = safePointJoints(p.safePoints.find((s) => s.id === 'home')!, p)!;
    const traj = buildTrajectory(p, steps, home);
    expect(traj.error).toBeNull();
    expect(checkProject(p).filter((f) => f.target === 'xpr_balance_pan').map((f) => [f.level, f.title])).toEqual([
      ['tip', 'XPR balance pan needs the left door open'],
    ]);
  });

  it('says so when a way in is not one the real instrument has', () => {
    const p = demoProject();
    const top = XPR.frames[0].entries.find((e) => e.key === 'top')!;
    const q = resolveAnchors({ ...p, components: p.components.map((c) => (c.id === 'xpr_balance_pan' ? withEntry(c, top) : c)) });
    const pan = q.components.find((c) => c.id === 'xpr_balance_pan')!;
    expect(pan.kind).toBe('station');
    const finding = checkProject(q).find((f) => f.target === 'xpr_balance_pan' && f.level === 'warning')!;
    expect(finding.title).toMatch(/from above is not a way in/);
    const fixed = resolveAnchors(finding.fix!.apply(q));
    expect(fixed.components.find((c) => c.id === 'xpr_balance_pan')).toMatchObject({ kind: 'side_rack', anchor: { yaw: -90 } });
  });

  it('survives a save and a load, and a file from a build with other models', () => {
    const p = demoProject();
    const saved = JSON.parse(JSON.stringify({ ...p, components: p.components.map((c) => (c.id === 'xpr_balance' ? { ...c, twin: 'balance', hide: ['terminal', 'nonsense'] } : c)) })) as Project;
    const back = normalizeProject(saved);
    expect(back.components.find((c) => c.id === 'xpr_balance')).toMatchObject({ kind: 'instrument', model: 'xpr_automatic', twin: 'balance', hide: ['terminal'] });
    expect(back.components.find((c) => c.id === 'xpr_balance_pan')).toEqual(p.components.find((c) => c.id === 'xpr_balance_pan'));
    expect(anchoredTo(back, 'xpr_balance').map((c) => c.id)).toEqual(['xpr_balance_pan']);

    const unknown = normalizeProject({ ...saved, components: saved.components.map((c) => (c.id === 'xpr_balance' ? { ...c, model: 'hplc_9000' } : c)) });
    expect(unknown.components.find((c) => c.id === 'xpr_balance')!.kind).toBe('block'); // still something to keep clear of
    expect(unknown.components.find((c) => c.id === 'xpr_balance_pan')!.anchor).toBeUndefined();
    expect(unknown.components.find((c) => c.id === 'xpr_balance_pan')).toMatchObject({ x: -0.2, y: 0.5, z: 0.072 });
  });

  it('follows the instrument the plugin reports', () => {
    const p = demoProject();
    const view = newTwinView();
    let told = 0;
    view.listeners.add(() => { told++; });
    const state: LiveState = {
      format: 'arm-loc-helper/twin@1',
      instruments: { balance: { model: 'xpr_automatic', driver: 'x.MTXPRBalance', joints: { right_door_joint: 0.16, left_door_joint: 0, dosing_module_joint: 0 }, busy: 'open_door' } },
      last: { instrument: 'balance', method: 'open_door', phase: 'start', args: { door: 'RightOuter' }, at: 1 },
    };
    applyLive(view, p, state);
    expect(jointsOf(view, 'xpr_balance', XPR).right_door_joint).toEqual({ q: 0, target: 0.16 }); // on its way
    expect(view.calls.get('xpr_balance')).toBe('Call started: balance.open_door(door="RightOuter")');
    expect(told).toBeGreaterThan(0);
    applyLive(view, p, state, true); // a page just opened: already there
    expect(jointsOf(view, 'xpr_balance', XPR).right_door_joint.q).toBe(0.16);

    // told which instrument it mirrors, it ignores the others
    const named = { ...p, components: p.components.map((c) => (c.id === 'xpr_balance' ? { ...c, twin: 'other_balance' } : c)) };
    const fresh = newTwinView();
    applyLive(fresh, named, state, true);
    expect(jointsOf(fresh, 'xpr_balance', XPR).right_door_joint.q).toBe(0);
  });
});
