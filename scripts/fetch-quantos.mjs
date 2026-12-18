// Downloads the METTLER TOLEDO Quantos Q2 model (URDF + OBJ meshes) from ChemLab-Assets into
// public/vendor/, which is gitignored: the model is CC BY-NC 4.0 (non-commercial use only, credit the
// release), so it is fetched on each machine rather than committed to this public repo.
//
//   node scripts/fetch-quantos.mjs
//
// Source: https://huggingface.co/datasets/MBZUAI/ChemLab-Assets (Song et al., 2026, release 1.5.0)
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = 'https://huggingface.co/datasets/MBZUAI/ChemLab-Assets/resolve/main/assets/basic40_batch02/t5_automation/mt_quantos_q2';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'public', 'vendor', 'chemlab', 'mt_quantos_q2');

async function get(rel) {
  const res = await fetch(`${BASE}/${rel}`);
  if (!res.ok) throw new Error(`${rel}: HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  await mkdir(path.dirname(path.join(out, rel)), { recursive: true });
  await writeFile(path.join(out, rel), body);
  return body.toString('utf8');
}

const urdf = await get('model.urdf');
const meshes = [...new Set([...urdf.matchAll(/filename="([^"]+)"/g)].map(m => m[1]))];
const libs = new Set();
for (const mesh of meshes) {
  const obj = await get(mesh);
  for (const m of obj.matchAll(/^mtllib\s+(\S+)/gm)) libs.add(path.posix.join(path.posix.dirname(mesh), m[1]));
}
for (const lib of libs) await get(lib);
console.log(`Quantos model: ${meshes.length} meshes, ${libs.size} material file(s) -> ${path.relative(root, out)}`);
