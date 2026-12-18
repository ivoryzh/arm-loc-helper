import React, { Component, Suspense, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { useFrame, useLoader } from '@react-three/fiber';
import * as THREE from 'three';
import URDFLoader from 'urdf-loader';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import type { QuantosDoors } from '../../lib/quantos';

// METTLER TOLEDO Quantos Q2 + XPE206DR from ChemLab-Assets (MBZUAI, CC BY-NC 4.0: non-commercial use only,
// credited in the panel). It is not in the repo: `node scripts/fetch-quantos.mjs` downloads it
// into public/vendor/, which is gitignored.
const MODEL_URL = `${import.meta.env.BASE_URL}vendor/chemlab/mt_quantos_q2/model.urdf`;

// Where a container stands on the weighing pan, in the model's own frame (+X right, +Y back,
// +Z up, origin on the bench under the balance): geometry_manifest.ports.container_seat.
const CONTAINER_SEAT: [number, number, number] = [0, -0.031, 0.069];
// The balance base's footprint (from its collision proxies), for the box it stands on.
const FOOTPRINT = { width: 0.24, depth: 0.38, centreY: 0.0335 };
// The touch terminal is detached: it stands on the bench just in front of the box. Its back edge
// is at y = -0.145 in the model, the box's front edge at -0.1565.
const TERMINAL_SHIFT_Y = -0.03;
const DOOR_SECONDS = 1.5;

type Materials = Awaited<ReturnType<MTLLoader['loadAsync']>>;
const materialLibraries = new Map<string, Promise<Materials | null>>();

// urdf-loader only reads STL and Collada; these meshes are OBJ with an MTL beside them.
function loadObj(path: string, manager: THREE.LoadingManager, _material: THREE.Material, done: (obj: THREE.Object3D, err?: Error) => void) {
  const url = new URL(path, window.location.href);
  new THREE.FileLoader(manager).loadAsync(url.href)
    .then(async (text) => {
      const source = String(text);
      const loader = new OBJLoader();
      const lib = /^mtllib\s+(\S+)/m.exec(source)?.[1];
      if (lib) {
        const libUrl = new URL(lib, url).href;
        if (!materialLibraries.has(libUrl)) {
          materialLibraries.set(libUrl, new MTLLoader(manager).loadAsync(libUrl)
            .then((m) => { m.preload(); return m; })
            .catch(() => null));
        }
        const materials = await materialLibraries.get(libUrl);
        if (materials) loader.setMaterials(materials);
      }
      done(loader.parse(source));
    })
    .catch((err) => done(new THREE.Group(), err instanceof Error ? err : new Error(String(err))));
}

// A class of its own: useLoader keeps one loader per class, so setting loadMeshCb on the shared
// URDFLoader would also send the arm's Collada meshes through the OBJ reader.
class ObjURDFLoader extends URDFLoader {
  constructor(manager?: THREE.LoadingManager) {
    super(manager);
    this.loadMeshCb = (path, meshManager, material, done) => (/\.obj$/i.test(path)
      ? loadObj(path, meshManager, material, done)
      : this.defaultMeshLoader(path, meshManager, material, done));
  }
}

interface QuantosProps {
  seat: [number, number, number]; // where a container stands on the pan, in the arm's base frame (m)
  yaw: number; // the balance's turn about the base's Z (rad, counter-clockwise from above); 0 = its front facing -Y
  doors: QuantosDoors;
}

const QuantosModel: React.FC<QuantosProps> = ({ seat, yaw, doors }) => {
  // @ts-ignore
  const robot = useLoader(ObjURDFLoader, MODEL_URL) as any;
  const open = useRef({ front: 0, side: 0 }); // how far each door is open, 0..1

  useFrame((_, dt) => {
    const step = dt / DOOR_SECONDS;
    const toward = (now: number, target: boolean) => Math.min(1, Math.max(0, now + (target ? step : -step)));
    open.current.front = toward(open.current.front, doors.front);
    open.current.side = toward(open.current.side, doors.side);

    const at = (name: string, fraction: number) => {
      const joint = robot.joints[name];
      if (joint) joint.setJointValue(joint.limit.lower + (joint.limit.upper - joint.limit.lower) * fraction);
    };
    at('front_door_lever_joint', open.current.front); // the door itself follows it (a mimic joint)
    at('side_door_left_joint', open.current.side);
    at('side_door_right_joint', open.current.side);
  });

  const c = Math.cos(yaw), s = Math.sin(yaw);
  const origin: [number, number, number] = [
    seat[0] - (c * CONTAINER_SEAT[0] - s * CONTAINER_SEAT[1]),
    seat[1] - (s * CONTAINER_SEAT[0] + c * CONTAINER_SEAT[1]),
    seat[2] - CONTAINER_SEAT[2],
  ];
  const boxHeight = origin[2];

  useEffect(() => {
    robot.joints.terminal_fixed?.position.set(0, TERMINAL_SHIFT_Y, -Math.max(boxHeight, 0));
  }, [robot, boxHeight]);

  return (
    // The arm's base frame is Z-up, three.js is Y-up (the same turn RobotArm makes).
    <group rotation={[-Math.PI / 2, 0, 0]}>
      <group position={origin} rotation={[0, 0, yaw]}>
        <primitive object={robot} dispose={null} />
        {boxHeight > 0.001 && (
          <mesh position={[0, FOOTPRINT.centreY, -boxHeight / 2]}>
            <boxGeometry args={[FOOTPRINT.width, FOOTPRINT.depth, boxHeight]} />
            <meshStandardMaterial color="#475569" roughness={0.8} />
          </mesh>
        )}
      </group>
    </group>
  );
};

// A missing model (not downloaded yet) leaves the rest of the scene alone.
class QuietBoundary extends Component<{ children?: ReactNode; onError: (e: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.onError(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

export default function Quantos(props: QuantosProps & { onError: (e: Error) => void }) {
  const { onError, ...model } = props;
  return (
    <QuietBoundary onError={onError}>
      <Suspense fallback={null}>
        <QuantosModel {...model} />
      </Suspense>
    </QuietBoundary>
  );
}
