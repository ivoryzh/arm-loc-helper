import type { GridConfig, ParsedLocation } from '../types';

// Tray geometry, shared by the 3D view and the generator. The same rule as Tray in
// python/ur_arm.py: well A1 is the tray's own location; the step from one column to the next
// comes from the taught last well of row A, and from one row to the next from the taught first
// well of the last row ('corners'), or else from dx along base X and dy along base Y ('spacing').

export type Vec3 = [number, number, number];

export const parseCoords = (coordinates: string): number[] =>
  coordinates.replace(/^\[|\]$/g, '').split(',').map(v => parseFloat(v.trim()));

export const MAX_ROWS = 26;

export const wellName = (row: number, col: number) => `${String.fromCharCode(65 + row)}${col + 1}`;

export const wellNames = (rows: number, cols: number): string[] => {
  const names: string[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) names.push(wellName(r, c));
  return names;
};

export const lastRowWell = (rows: number) => wellName(rows - 1, 0);
export const lastColWell = (cols: number) => wellName(0, cols - 1);

export interface TraySteps {
  colStep: Vec3;
  rowStep: Vec3;
}

// Why this tray cannot be laid out yet, or null when it can.
export const trayProblem = (config: GridConfig, locations: ParsedLocation[]): string | null => {
  if (!(config.rows >= 1 && config.rows <= MAX_ROWS)) return `A tray has 1 to ${MAX_ROWS} rows`;
  if (!(config.cols >= 1)) return 'A tray has at least one column';
  if (config.mode !== 'corners') return null;
  const has = (name?: string) => !!name && locations.some(l => l.name === name && l.type === 'p');
  if (config.cols > 1 && !has(config.rowEnd)) return `Choose the taught point of well ${lastColWell(config.cols)}`;
  if (config.rows > 1 && !has(config.colEnd)) return `Choose the taught point of well ${lastRowWell(config.rows)}`;
  return null;
};

export const traySteps = (origin: number[], config: GridConfig, locations: ParsedLocation[]): TraySteps => {
  const pointOf = (name?: string) => {
    const loc = locations.find(l => l.name === name && l.type === 'p');
    return loc ? parseCoords(loc.coordinates) : null;
  };
  const step = (corner: string | undefined, count: number, spacing: Vec3): Vec3 => {
    if (count <= 1) return [0, 0, 0];
    if (config.mode !== 'corners') return spacing;
    const end = pointOf(corner);
    if (!end) return [0, 0, 0];
    return [0, 1, 2].map(i => (end[i] - origin[i]) / (count - 1)) as Vec3;
  };
  return {
    colStep: step(config.rowEnd, config.cols, [config.dx, 0, 0]),
    rowStep: step(config.colEnd, config.rows, [0, config.dy, 0]),
  };
};

export const wellPosition = (origin: number[], steps: TraySteps, row: number, col: number): Vec3 =>
  [0, 1, 2].map(i => origin[i] + col * steps.colStep[i] + row * steps.rowStep[i]) as Vec3;

// Names of points used as a corner by a tray that is set up: they are wells of that tray.
export const cornerNames = (configs: Record<string, GridConfig>, locations: ParsedLocation[]): Set<string> => {
  const names = new Set<string>();
  Object.values(configs).forEach(config => {
    if (!config?.isGrid || config.mode !== 'corners' || trayProblem(config, locations)) return;
    if (config.cols > 1 && config.rowEnd) names.add(config.rowEnd);
    if (config.rows > 1 && config.colEnd) names.add(config.colEnd);
  });
  return names;
};
