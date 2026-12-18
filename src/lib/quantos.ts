// The LLE script's waypoints for a holder or a vial on the Quantos pan, tried in this order.
export const BALANCE_WAYPOINTS = ['Bal_Holder_In_p', 'Balance_Vial_In_p'];

export type BalanceDoor = 'front' | 'side' | 'all';
export interface QuantosDoors { front: boolean; side: boolean }

// What the LLE deck's open_balance_door / close_balance_door(door=...) leave open.
export const setDoors = (doors: QuantosDoors, door: BalanceDoor, open: boolean): QuantosDoors => ({
  front: door === 'side' ? doors.front : open,
  side: door === 'front' ? doors.side : open,
});
