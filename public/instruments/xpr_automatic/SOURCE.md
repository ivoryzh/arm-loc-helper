# XPR Automatic balance model

Copied from https://github.com/ivoryzh/sdl-instrument-models (`instruments/xpr_automatic`, commit ac8b007, MIT: see `LICENSE`).
Do not edit these files here: change `params.json` (or the binding) in that repository, rebuild, and copy again:

    urdf/xpr_automatic.urdf                              the balance with an empty dosing head holder
    meshes/{base_link,right_door,left_door,dosing_module,weighing_pan,terminal}.obj
    bindings/mt_xpr_balance.MTXPRBalance.json            which joints the driver's methods move ("sdl-twin-binding/1")

The `.mtl` files are left out: the page gives each `usemtl` name its own material (`InstrumentBody.tsx`).

Frame: origin on the bench under the centre of the weighing pan, +x toward the operator, +y to the operator's right,
+z up, metres.

`src/lib/instruments.ts` (`INSTRUMENTS.xpr_automatic`) repeats the numbers the deck needs (joint limits, named points,
the envelope); `tests/instruments.test.ts` checks them against the URDF and the meshes here, so a new copy that moved
something fails the tests until the table follows. `arm_loc_helper/twin.py` reads the URDF and the binding from the
built copy of this folder (`arm_loc_helper/static/instruments/`).

METTLER TOLEDO, XPR and Quantos are trademarks of their owner; the names only say which instrument the model represents.
