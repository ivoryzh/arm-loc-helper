// The inspector for an instrument drawn from a model: where it stands, its moving parts (a slider
// each), its driver's calls played from the binding file, the named points the arm can go to, and
// which IvoryOS instrument it mirrors when the page runs as the IvoryOS Next plugin.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Copy, MapPin, Play, Radio, Trash2 } from 'lucide-react';
import {
  allIds, anchoredTo, entryFacingRobot, makeAnchored, removeComponent, slug, uniqueId, type DeckComponent,
} from '../../lib/deck';
import { boundCalls, callLabel, modelOf, type Binding, type InstrumentModel } from '../../lib/instruments';
import { jointsOf, playCall, setTargets, type TwinView } from '../../lib/twin';
import { useStore } from '../../state';
import { NumberField, Row, Section, SelectField, TextField, Toggle } from './fields';
import { renameId } from './Inspector';

const MM = { scale: 1000, unit: 'mm', digits: 1 };
const DEG = { unit: '°', digits: 2 };

/** Draw again whenever an instrument's targets, last call or live connection change. */
// eslint-disable-next-line react-refresh/only-export-components
export function useTwinVersion(view: TwinView): number {
  return useSyncExternalStore(
    (fn) => {
      view.listeners.add(fn);
      return () => { view.listeners.delete(fn); };
    },
    () => view.version,
  );
}

const loaded = new Map<string, Promise<Binding[]>>();

/** A model's binding files, fetched once. */
function useBindings(model: InstrumentModel): Binding[] | null {
  const [bindings, setBindings] = useState<Binding[] | null>(null);
  useEffect(() => {
    let alive = true;
    if (!loaded.has(model.id)) {
      // BASE_URL, not "/": the page may be served from a subpath
      loaded.set(model.id, Promise.all(model.bindings.map((b) => fetch(`${import.meta.env.BASE_URL}${b}`).then((r) => r.json() as Promise<Binding>))));
    }
    loaded.get(model.id)!.then((b) => { if (alive) setBindings(b); }, () => {
      loaded.delete(model.id);
      if (alive) setBindings([]);
    });
    return () => { alive = false; };
  }, [model]);
  return bindings;
}

export function InstrumentInspector({ c }: { c: DeckComponent }) {
  const { project, update, select, twin } = useStore();
  const model = modelOf(c.model)!;
  const view = twin.current;
  useTwinVersion(view);
  const bindings = useBindings(model);
  const [values, setValues] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const joints = jointsOf(view, c.id, model);
  const set = (change: Partial<DeckComponent>, key?: string) =>
    update((p) => ({ ...p, components: p.components.map((x) => (x.id === c.id ? { ...x, ...change } : x)) }), key ? `${c.id}.${key}` : undefined);
  const points = anchoredTo(project, c.id);
  const live = view.live;
  const liveNames = Object.entries(live.state?.instruments ?? {}).filter(([, i]) => i.model === model.id).map(([name]) => name);
  const mirrored = c.twin ? liveNames.includes(c.twin) : liveNames.length > 0;

  const play = (binding: Binding, method: string, args: Record<string, unknown>, label: string) => {
    setBusy(true);
    void playCall(view, c.id, model, binding, method, args, label).finally(() => setBusy(false));
  };

  return (
    <div className="inspector">
      <Section title={c.label} aside={<span className="chip">instrument</span>}>
        <TextField label="Name" value={c.label} onChange={(v) => set({ label: v }, 'label')} />
        <TextField label="Python name" mono value={c.id} onCommit={(v) => {
          update((p) => renameId(p, 'component', c.id, v));
          select({ type: 'component', id: uniqueId(slug(v), allIds(project).filter((x) => x !== c.id)) });
        }} />
        <p className="muted small">{model.label}, drawn from its model. The arm goes to its named points, below.</p>
      </Section>

      <Section title="Stands at">
        <Row>
          <NumberField label="X" value={c.x} onChange={(v) => set({ x: v }, 'x')} {...MM} />
          <NumberField label="Y" value={c.y} onChange={(v) => set({ y: v }, 'y')} {...MM} />
          <NumberField label="Z" value={c.z} onChange={(v) => set({ z: v }, 'z')} {...MM} title="What it stands on: the bench, or a plate on it" />
        </Row>
        <NumberField label="Turn" value={c.yaw} onChange={(v) => set({ yaw: v }, 'yaw')} {...DEG}
          title="Its rotation about the base z axis. At 0° the operator's side faces +X and its right door +Y." />
        <p className="muted small">The point under the centre of the weighing pan, on what it stands on.</p>
      </Section>

      <Section title="Moving parts">
        {model.joints.map((j) => {
          const s = joints[j.name];
          const k = j.unit === 'm' ? 1000 : 180 / Math.PI;
          return (
            <div key={j.name} className="joint">
              <div className="joint-head">
                <span>{j.label}</span>
                <span className="muted small mono">{(s.target * k).toFixed(0)} {j.unit === 'm' ? 'mm' : '°'}</span>
              </div>
              <input type="range" aria-label={j.label} min={j.lower * k} max={j.upper * k} step={1} value={s.target * k}
                onChange={(e) => setTargets(view, c.id, model, { [j.name]: Number(e.target.value) / k }, true)} />
              <div className="seg small">
                <button className={s.target === j.lower ? 'on' : ''} onClick={() => setTargets(view, c.id, model, { [j.name]: j.lower })}>{j.ends[0]}</button>
                <button className={s.target === j.upper ? 'on' : ''} onClick={() => setTargets(view, c.id, model, { [j.name]: j.upper })}>{j.ends[1]}</button>
              </div>
            </div>
          );
        })}
        <p className="muted small">The buttons move a part at the speed its model allows ({(model.joints[0].velocity * 1000).toFixed(0)} mm/s); the slider puts it there.</p>
      </Section>

      <Section title="Driver calls" aside={<Play size={14} />}>
        {bindings === null && <p className="muted small">Reading the binding…</p>}
        {bindings?.length === 0 && <p className="muted small">No driver binding came with this model.</p>}
        {bindings?.map((b) => (
          <div key={`${b.driver.pip_name}.${b.driver.class}`} className="stack">
            <p className="small">What <code>{b.driver.class}</code> (<code>{b.driver.pip_name}</code>) does to the model, from its binding file:</p>
            {boundCalls(b).map((call) => {
              const value = call.valueArg ? values[`${call.method}.${call.valueArg}`] ?? 50 : undefined;
              const label = callLabel(call, value);
              return (
                <button key={label} className="btn mono small" disabled={busy}
                  onClick={() => play(b, call.method, { ...call.args, ...(call.valueArg ? { [call.valueArg]: value } : {}) }, label)}>{label}</button>
              );
            })}
            {[...new Set(boundCalls(b).filter((x) => x.valueArg).map((x) => `${x.method}.${x.valueArg}`))].map((key) => (
              <NumberField key={key} label={key} value={values[key] ?? 50} onChange={(v) => setValues((old) => ({ ...old, [key]: v }))} digits={1} />
            ))}
            {(b.notes ?? []).map((n) => <p key={n} className="muted small">{n}</p>)}
          </div>
        ))}
        {view.calls.get(c.id) && <p className="small mono" role="status">{view.calls.get(c.id)}</p>}
      </Section>

      <Section title="Locations" aside={<MapPin size={14} />}>
        {model.frames.map((f) => {
          const mine = points.filter((x) => x.anchor!.frame === f.name);
          return (
            <div key={f.name} className="stack">
              <p className="small"><strong>{f.label}</strong> <code>{f.name}</code><br /><span className="muted">{f.hint}</span></p>
              {mine.map((x) => (
                <button key={x.id} className="btn small" onClick={() => select({ type: 'component', id: x.id })}>
                  <MapPin size={13} /> <span className="mono">{x.id}</span>
                </button>
              ))}
              <button className="btn small" onClick={() => {
                const x = makeAnchored(project, c, f, entryFacingRobot(c, f));
                update((p) => ({ ...p, components: [...p.components, x] }));
                select({ type: 'component', id: x.id });
              }}>{mine.length ? 'Add another location here' : 'Make it a location for the arm'}</button>
            </div>
          );
        })}
      </Section>

      <Section title="Live twin" aside={<Radio size={14} />}>
        {live.status === 'off' ? (
          <p className="muted small">Not connected. Opened as the IvoryOS Next plugin, this page follows the deck's own {model.label}: a driver call there moves the parts here.</p>
        ) : (
          <>
            <p className="small" role="status">
              {live.status === 'on' ? 'Connected to IvoryOS. ' : 'Connecting to IvoryOS… '}
              {liveNames.length ? `Its ${model.label}: ${liveNames.join(', ')}.` : `The deck has no instrument with a binding for this model.`}
            </p>
            <SelectField label="Mirrors" value={c.twin ?? ''} onChange={(v) => set({ twin: v || undefined })}
              options={[{ value: '', label: 'Any instrument of this model' },
                ...[...new Set([...liveNames, ...(c.twin ? [c.twin] : [])])].map((n) => ({ value: n, label: n }))]} />
            {!mirrored && c.twin && <p className="small bad">The deck has no <code>{c.twin}</code> with this model's driver.</p>}
          </>
        )}
      </Section>

      <Section title="Model">
        {model.optional.map((o) => (
          <Toggle key={o.link} label={`Show the ${o.label.toLowerCase()}`} hint={o.hint} checked={!(c.hide ?? []).includes(o.link)}
            onChange={(on) => set({ hide: on ? (c.hide ?? []).filter((l) => l !== o.link) : [...(c.hide ?? []), o.link] })} />
        ))}
        <p className="muted small">From {model.source}.</p>
        {model.notes.map((n) => <p key={n} className="muted small">{n}</p>)}
      </Section>

      <div className="actions">
        <button className="btn" onClick={() => {
          const id = uniqueId(c.id, allIds(project));
          update((p) => ({ ...p, components: [...p.components, { ...c, id, label: `${c.label} copy`, x: c.x + 0.05, y: c.y + 0.05 }] }));
          select({ type: 'component', id });
        }}><Copy size={14} /> Duplicate</button>
        <button className="btn danger" onClick={() => update((p) => removeComponent(p, c.id))}><Trash2 size={14} /> Delete</button>
      </div>
    </div>
  );
}
