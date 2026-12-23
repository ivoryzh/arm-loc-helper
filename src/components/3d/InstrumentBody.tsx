// An instrument drawn from its model: the URDF in public/instruments/<id>/ with one OBJ per link, in
// the model's own frame (origin on the bench at the point a robot works at). Its joints come from
// the store's twin view every frame; until the model is in, and if it never arrives, its envelope is
// drawn as a wire box so the bench is never empty there.
import { useEffect, useMemo, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import URDFLoader, { type URDFRobot } from 'urdf-loader';
import type { DeckComponent } from '../../lib/deck';
import type { InstrumentModel } from '../../lib/instruments';
import { stepJoints } from '../../lib/twin';
import { useStore } from '../../state';

// The OBJ files group their faces by material name (usemtl); each name gets a material here. Shared
// by every instrument on the deck, so never disposed with one of them.
const solid = (color: number, roughness = 0.6, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
const MATERIALS: Record<string, THREE.Material> = {
  housing_white: solid(0xe7e5e0, 0.55),
  frame_grey: solid(0x9ca3af, 0.4, 0.5),
  dark_grey: solid(0x2b2d31, 0.6),
  rubber_black: solid(0x17181a, 0.9),
  steel: solid(0xc4c8cf, 0.3, 0.8),
  screen: solid(0x1e3a5f, 0.2),
  status_light: new THREE.MeshStandardMaterial({ color: 0x34d399, emissive: 0x059669, emissiveIntensity: 0.6 }),
  head_clear: new THREE.MeshPhysicalMaterial({ color: 0xf1f5f9, roughness: 0.6, transparent: true, opacity: 0.8 }),
  glass: new THREE.MeshPhysicalMaterial({ color: 0xdbe7f5, roughness: 0.05, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }),
  top_panel: new THREE.MeshPhysicalMaterial({ color: 0xe2e8f0, roughness: 0.7, transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide }),
};
const FALLBACK = MATERIALS.housing_white;

/** One mesh per material group of a loaded OBJ, so that glass neither casts a shadow nor hides what is behind it. */
function partsOf(obj: THREE.Object3D): THREE.Group {
  const parts = new THREE.Group();
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    const groups = m.geometry.groups.length ? m.geometry.groups : [{ start: 0, count: Infinity, materialIndex: 0 }];
    for (const g of groups) {
      const material = MATERIALS[mats[g.materialIndex ?? 0]?.name] ?? FALLBACK;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', m.geometry.getAttribute('position'));
      if (m.geometry.getAttribute('normal')) geometry.setAttribute('normal', m.geometry.getAttribute('normal'));
      geometry.setDrawRange(g.start, g.count);
      const part = new THREE.Mesh(geometry, material);
      part.castShadow = !material.transparent;
      part.receiveShadow = !material.transparent;
      if (material.transparent) part.renderOrder = 1;
      parts.add(part);
    }
  });
  return parts;
}

/** The model's URDF with every mesh in, or null: still loading, or a file did not arrive. */
function useInstrumentModel(urdf: string): URDFRobot | null {
  const [loaded, setLoaded] = useState<{ urdf: string; robot: URDFRobot } | null>(null);
  useEffect(() => {
    let alive = true, failed = false, pending = 0;
    let robot: URDFRobot | null = null;
    const settle = () => {
      if (alive && !failed && robot && !pending) setLoaded({ urdf, robot });
    };
    const loader = new URDFLoader();
    loader.loadMeshCb = (path, manager, _material, done) => { // one OBJ per link, beside the URDF (../meshes/<link>.obj)
      pending++;
      const finish = (mesh: THREE.Object3D, err?: Error) => {
        done(mesh, err);
        if (err) {
          failed = true;
          console.warn(`An instrument mesh did not load (${path}); drawing its outline.`);
        }
        pending--;
        settle();
      };
      new OBJLoader(manager).load(path, (obj) => finish(partsOf(obj)), undefined, (err) => finish(new THREE.Group(), err as Error));
    };
    // BASE_URL, not "/": the page may be served from a subpath (/plugins/arm_loc_helper/)
    loader.load(`${import.meta.env.BASE_URL}${urdf}`, (r) => {
      robot = r;
      settle();
    }, undefined, () => {
      failed = true;
      console.warn(`An instrument model did not load (${urdf}); drawing its outline.`);
    });
    return () => {
      alive = false;
    };
  }, [urdf]);
  return loaded && loaded.urdf === urdf ? loaded.robot : null;
}

export function InstrumentBody({ c, model, selected }: { c: DeckComponent; model: InstrumentModel; selected: boolean }) {
  const robot = useInstrumentModel(model.urdf);
  const { twin } = useStore();
  const outline = useMemo(() => {
    const { min, max } = model.bounds;
    return {
      geometry: new THREE.EdgesGeometry(new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2])),
      at: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2] as [number, number, number],
    };
  }, [model]);

  useEffect(() => {
    if (!robot) return;
    for (const o of model.optional) if (robot.links[o.link]) robot.links[o.link].visible = !(c.hide ?? []).includes(o.link);
  }, [robot, model, c.hide]);

  useFrame((_, dt) => {
    const joints = stepJoints(twin.current, c.id, model, dt);
    if (robot) for (const j of model.joints) robot.joints[j.name]?.setJointValue(joints[j.name].q);
  });

  return (
    <group>
      {robot && <primitive object={robot} dispose={null} />}
      {(!robot || selected) && (
        <lineSegments geometry={outline.geometry} position={outline.at}>
          <lineBasicMaterial color={selected ? '#f59e0b' : '#64748b'} transparent opacity={selected && robot ? 0.35 : 0.7} />
        </lineSegments>
      )}
    </group>
  );
}
