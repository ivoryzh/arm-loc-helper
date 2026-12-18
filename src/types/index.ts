export interface ParsedLocation {
  name: string;
  type: string;
  coordinates: string;
}

export interface GridConfig {
  isGrid: boolean;
  cols: number;
  rows: number;
  dx: number;
  dy: number;
  // 'corners': the step between wells comes from two more taught points (see lib/tray.ts)
  mode?: 'spacing' | 'corners';
  rowEnd?: string; // location of the last well in row A (A<cols>)
  colEnd?: string; // location of the first well in the last row (<last row>1)
}

export type ApiType = 'ur_rtde' | 'ti_robots' | 'cri';
export type URModel = 'UR3' | 'UR5' | 'UR10';

export interface MoveSequenceItem {
  moveType: string;
  target: string;
}

export interface CustomModel {
  id: string;
  name: string;
  url: string; // Blob URL
  x: number; // UR coordinate
  y: number; // UR coordinate
  z: number; // UR coordinate
  rotationY: number; // In radians
  width: number; // In meters
}
