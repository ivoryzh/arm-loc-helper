// Prints the Python the page generates, for the tests in python/tests:
//   node --experimental-strip-types scripts/generate.ts input.json
// input.json: { "script": "<.script text>", "configs": { ...GridConfig by location }, "api": "ur_rtde", "name": "x.script" }
import { readFileSync } from 'node:fs';
import { parseScript } from '../src/lib/parser.ts';
import { generatePython } from '../src/lib/generator.ts';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { locations } = parseScript(input.script);
process.stdout.write(generatePython(locations, input.configs ?? {}, input.api ?? 'ur_rtde', input.name));
