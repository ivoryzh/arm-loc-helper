"""The live twin: a binding read into joint targets, the state kept from calls, and a deck's
instrument mirrored through the ivoryos-next plugin."""
import asyncio
import enum
import importlib.util
import pathlib

import pytest

from arm_loc_helper import twin

ROOT = pathlib.Path(__file__).resolve().parent.parent
MODELS = twin.load_models(str(ROOT / "public" / "instruments"))
XPR = MODELS["xpr_automatic"]
BINDING = XPR.bindings[0]
LIMITS = XPR.limits(BINDING)


class Doors(enum.Enum):  # as mt_xpr_balance spells them
    LEFT_OUTER = "LeftOuter"
    RIGHT_OUTER = "RightOuter"


class MTXPRBalance:
    """A stand-in with the driver's class name and the methods the binding names."""

    def __init__(self):
        self.calls = []

    def open_door(self, door: Doors):
        self.calls.append(("open_door", door))

    def close_door(self, door: Doors):
        self.calls.append(("close_door", door))

    def set_door_position(self, door: Doors, position: float = 100):
        self.calls.append(("set_door_position", door, position))

    def start_automated_dosing(self, target_mg: float = 1.0):
        if target_mg < 0:
            raise ValueError("no")
        return target_mg

    @property
    def smart_automated_dosing(self):  # a property of that name must never be read
        raise AssertionError("a property was read")


def test_the_packaged_model_is_read_from_its_own_files():
    assert LIMITS == {"right_door_joint": (0.0, 0.16), "left_door_joint": (0.0, 0.16), "dosing_module_joint": (0.0, 0.15)}
    assert BINDING["driver"]["class"] == "MTXPRBalance"
    # the built page carries the same files, which is where the plugin reads them
    built = ROOT / "arm_loc_helper" / "static" / "instruments"
    if built.exists():
        assert twin.load_models(str(built))["xpr_automatic"].bindings == XPR.bindings


def test_a_call_becomes_joint_targets():
    t = lambda method, args, phase="start": twin.targets(BINDING, LIMITS, method, args, phase)
    assert t("open_door", {"door": "LeftOuter"}) == {"left_door_joint": 0.16}
    assert t("open_door", {"door": Doors.RIGHT_OUTER}) == {"right_door_joint": 0.16}  # an Enum by its value
    assert t("close_door", {"door": "RightOuter"}) == {"right_door_joint": 0.0}
    assert t("open_door", {"door": "LeftInner"}) == {}       # a door the model does not have
    assert t("open_door", {}) == {} and t("weigh", {}) == {}  # no argument; a method that is not bound
    assert t("set_door_position", {"door": "LeftOuter", "position": 50}) == {"left_door_joint": 50 * 0.0016}
    assert t("set_door_position", {"door": "LeftOuter", "position": 250}) == {"left_door_joint": 0.16}  # kept in its limits
    assert t("set_door_position", {"door": "LeftOuter", "position": None}) == {}
    assert t("start_automated_dosing", {}) == {"dosing_module_joint": 0.15}
    assert t("start_automated_dosing", {}, "end") == {"dosing_module_joint": 0.0}
    several = {"format": twin.BINDING_FORMAT, "instrument": "xpr_automatic", "methods": {"open_door": {"on_start": [
        {"joint": {"arg": "side", "values": {"all": ["left_door_joint", "right_door_joint"], "left": "left_door_joint"}}, "to": "upper"}]}}}
    assert twin.targets(several, LIMITS, "open_door", {"side": "all"}, "start") == {"left_door_joint": 0.16, "right_door_joint": 0.16}


def test_the_state_follows_calls_and_takes_back_a_failed_one():
    hub = twin.Hub()
    hub.add("balance", XPR, BINDING, "x.MTXPRBalance")
    assert hub.snapshot()["instruments"]["balance"]["joints"] == {"right_door_joint": 0.0, "left_door_joint": 0.0, "dosing_module_joint": 0.0}
    state = hub.event("balance", {"phase": "start", "method": "open_door", "args": {"door": Doors.LEFT_OUTER}, "started": 1.0})
    assert state["instruments"]["balance"]["joints"]["left_door_joint"] == 0.16
    assert state["instruments"]["balance"]["busy"] == "open_door"
    assert state["last"]["args"] == {"door": "LeftOuter"} and state["last"]["phase"] == "start"
    state = hub.event("balance", {"phase": "end", "method": "open_door", "args": {"door": Doors.LEFT_OUTER}, "started": 1.0, "result": None})
    assert state["instruments"]["balance"]["joints"]["left_door_joint"] == 0.16 and state["instruments"]["balance"]["busy"] is None
    # dosing: down while the call runs, home when it returns, also when it fails
    assert hub.event("balance", {"phase": "start", "method": "start_automated_dosing", "args": {}, "started": 2.0})["instruments"]["balance"]["joints"]["dosing_module_joint"] == 0.15
    assert hub.event("balance", {"phase": "end", "method": "start_automated_dosing", "args": {}, "started": 2.0, "error": "x"})["instruments"]["balance"]["joints"]["dosing_module_joint"] == 0.0
    # a door call that fails: taken as not having moved
    hub.event("balance", {"phase": "start", "method": "close_door", "args": {"door": "LeftOuter"}, "started": 3.0})
    state = hub.event("balance", {"phase": "end", "method": "close_door", "args": {"door": "LeftOuter"}, "started": 3.0, "error": "jammed"})
    assert state["instruments"]["balance"]["joints"]["left_door_joint"] == 0.16 and state["last"]["error"] == "jammed"
    assert hub.event("nobody", {"phase": "start", "method": "open_door", "args": {}})["last"] == state["last"]


def test_keyworded_hands_on_the_whole_call():
    seen = []

    def inner(**kwargs):
        seen.append(kwargs)
        return "ok"

    def method(door, position=100, *, fast=False):
        return inner(door=door, position=position, fast=fast)

    wrapped = twin.keyworded(lambda **k: inner(**k))  # nothing to bind: unchanged behaviour
    assert wrapped(a=1) == "ok" and seen.pop() == {"a": 1}

    observed = []

    def observing(*args, **kwargs):  # what observe() sees: keyword arguments only
        observed.append(dict(kwargs))
        return method(*args, **kwargs)
    observing.__signature__ = __import__("inspect").signature(method)

    call = twin.keyworded(observing)
    assert call("left") == "ok"
    assert observed.pop() == {"door": "left", "position": 100, "fast": False}
    assert call("left", 20, fast=True) == "ok" and observed.pop() == {"door": "left", "position": 20, "fast": True}
    with pytest.raises(TypeError):
        call()  # a wrong call still fails as the method's own
    starred = lambda *a: a
    assert twin.keyworded(starred) is starred

    async def later(x, y=2):
        return x + y
    assert asyncio.run(twin.keyworded(later)(1)) == 3


def test_a_binding_is_found_by_class_and_properties_are_left_alone():
    driver = MTXPRBalance()
    model, binding = twin.find_binding(MODELS, driver)
    assert model is XPR and binding is BINDING
    assert twin.find_binding(MODELS, object()) is None
    assert twin.bound_methods(driver, binding) == ["open_door", "close_door", "set_door_position", "start_automated_dosing"]


needs_edge = pytest.mark.skipif(importlib.util.find_spec("ivoryos_edge") is None, reason="ivoryos-next edge server not installed")
built = pytest.mark.skipif(not (ROOT / "arm_loc_helper" / "static" / "instruments").exists(), reason="page not built (npm run build)")


@built
@needs_edge
def test_a_deck_instrument_is_mirrored_through_the_plugin():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from ivoryos_edge.plugins import start_plugin

    from arm_loc_helper import next_plugin

    class Balance:  # a deck's own class around the driver, calling it positionally as decks do
        def __init__(self):
            self.quan = MTXPRBalance()

        def open_door(self, side: str = "all"):
            if side in ("all", "left"):
                self.quan.open_door(Doors.LEFT_OUTER)
            if side in ("all", "right"):
                self.quan.open_door(Doors.RIGHT_OUTER)

    direct, wrapped, other = MTXPRBalance(), Balance(), object()
    next_plugin._asked.clear()
    next_plugin.mirror("glovebox_balance", wrapped.quan)
    next_plugin.mirror("missing")
    app = FastAPI()
    try:
        assert start_plugin(app, next_plugin.plugin, {"balance": direct, "glovebox_balance": wrapped, "pump": other}) is None
        with TestClient(app) as client:
            state = client.get("/plugins/arm_loc_helper/api/twin").json()
            assert state["format"] == twin.STATE_FORMAT
            assert set(state["instruments"]) == {"balance", "glovebox_balance"}
            assert state["instruments"]["balance"]["model"] == "xpr_automatic"
            assert {r["instrument"]: r["mirrored"] for r in state["report"]} == {"balance": True, "glovebox_balance": True, "missing": False}
            # the signature IvoryOS reads is the driver's own
            import inspect
            assert list(inspect.signature(direct.open_door).parameters) == ["door"]
            assert list(inspect.signature(direct.set_door_position).parameters) == ["door", "position"]

            with client.websocket_connect("/plugins/arm_loc_helper/events") as ws:
                assert ws.receive_json()["instruments"]["balance"]["joints"]["right_door_joint"] == 0.0  # the last state, on connecting
                direct.open_door(door=Doors.RIGHT_OUTER)  # as IvoryOS calls it
                started, ended = ws.receive_json(), ws.receive_json()
                assert started["last"]["phase"] == "start" and started["instruments"]["balance"]["joints"]["right_door_joint"] == 0.16
                assert started["instruments"]["balance"]["busy"] == "open_door"
                assert ended["last"] == dict(ended["last"], phase="end", method="open_door", args={"door": "RightOuter"})
                assert ended["instruments"]["balance"]["busy"] is None
                direct.set_door_position(Doors.LEFT_OUTER)  # positional, the default left out
                assert ws.receive_json()["instruments"]["balance"]["joints"]["left_door_joint"] == 0.16
                ws.receive_json()
                direct.set_door_position(door=Doors.LEFT_OUTER, position=25)
                assert ws.receive_json()["instruments"]["balance"]["joints"]["left_door_joint"] == pytest.approx(0.04)
                ws.receive_json()
                with pytest.raises(ValueError):
                    direct.start_automated_dosing(-1)
                down, up = ws.receive_json(), ws.receive_json()
                assert down["instruments"]["balance"]["joints"]["dosing_module_joint"] == 0.15
                assert up["instruments"]["balance"]["joints"]["dosing_module_joint"] == 0.0 and up["last"]["error"] == "no"

                wrapped.open_door("left")  # the deck's class, which calls its driver positionally
                assert ws.receive_json()["instruments"]["glovebox_balance"]["joints"] == {
                    "right_door_joint": 0.0, "left_door_joint": 0.16, "dosing_module_joint": 0.0}
            assert direct.calls[0] == ("open_door", Doors.RIGHT_OUTER) and direct.calls[1] == ("set_door_position", Doors.LEFT_OUTER, 100)
            # a page opened now starts from where things are
            now = client.get("/plugins/arm_loc_helper/api/twin").json()["instruments"]
            assert now["balance"]["joints"]["right_door_joint"] == 0.16 and now["glovebox_balance"]["joints"]["left_door_joint"] == 0.16
    finally:
        next_plugin._asked.clear()
        next_plugin.hub.clear()
