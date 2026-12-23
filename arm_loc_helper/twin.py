"""The live twin's Python side: which joints of an instrument's model a driver call moves.

An instrument model (a URDF, copied into `static/instruments/<id>/` with the page) comes with
driver bindings (`bindings/*.json`, format "sdl-twin-binding/1", defined in sdl-instrument-models):
per driver method, the joints it moves when the call starts and when it returns. This module reads
them, turns a call into joint targets exactly as the page does (`bindingTargets` in
`src/lib/instruments.ts`; the tests run both on the same calls), and keeps each mirrored
instrument's joints, so that the page can be sent the whole state at any moment: one opened in the
middle of a run starts from where things are.

Standard library only, and nothing here imports a driver.
"""
import enum
import functools
import glob
import inspect
import json
import os
import threading
import time
import xml.etree.ElementTree as ET
from typing import Any, Callable, Dict, List, Optional, Tuple

BINDING_FORMAT = "sdl-twin-binding/1"
STATE_FORMAT = "arm-loc-helper/twin@1"
MODELS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "instruments")

Limits = Dict[str, Tuple[float, float]]


def joint_limits(urdf_path: str) -> Limits:
    """The moving joints of a URDF: name -> (lower, upper)."""
    out = {}
    for joint in ET.parse(urdf_path).getroot().findall("joint"):
        limit = joint.find("limit")
        if joint.get("type") in ("prismatic", "revolute") and limit is not None:
            out[joint.get("name")] = (float(limit.get("lower", 0)), float(limit.get("upper", 0)))
    return out


class Model:
    """One instrument model on disk: its joints' limits and the bindings that came with it."""

    def __init__(self, folder: str):
        self.id = os.path.basename(os.path.normpath(folder))
        self.folder = folder
        self.bindings = []  # type: List[dict]
        self._limits = {}  # type: Dict[str, Limits]
        for path in sorted(glob.glob(os.path.join(folder, "bindings", "*.json"))):
            with open(path) as f:
                self.bindings.append(check_binding(json.load(f), path))

    def limits(self, binding: dict) -> Limits:
        """The limits of the URDF a binding is written against (`urdf`, relative to the model's folder)."""
        urdf = binding.get("urdf") or ""
        if urdf not in self._limits:
            self._limits[urdf] = joint_limits(os.path.join(self.folder, urdf))
        return self._limits[urdf]


def check_binding(binding: Any, where: str = "binding") -> dict:
    if not isinstance(binding, dict) or binding.get("format") != BINDING_FORMAT:
        raise ValueError("%s is not a %s file" % (where, BINDING_FORMAT))
    if not isinstance(binding.get("methods"), dict) or not binding.get("instrument"):
        raise ValueError("%s needs 'instrument' (the model's id) and 'methods'" % where)
    return binding


def load_models(root: str = MODELS_DIR) -> Dict[str, Model]:
    """Every model under `root` (the built page's `instruments/` folder)."""
    models = {}
    for folder in sorted(glob.glob(os.path.join(root, "*", ""))):
        if glob.glob(os.path.join(folder, "urdf", "*.urdf")):
            model = Model(folder)
            models[model.id] = model
    return models


def find_binding(models: Dict[str, Model], obj: Any) -> Optional[Tuple[Model, dict]]:
    """The binding written for `obj`'s class: by module and class name, else by class name alone
    (a simulated or vendored copy of a driver keeps the class's name but lives in another module)."""
    classes = [c for c in type(obj).__mro__ if c is not object]
    by_name = None
    for model in models.values():
        for binding in model.bindings:
            driver = binding.get("driver") or {}
            for cls in classes:
                if cls.__name__ != driver.get("class"):
                    continue
                if cls.__module__ == driver.get("module"):
                    return model, binding
                by_name = by_name or (model, binding)
    return by_name


# ------------------------------------------------------------------------------- a call's targets

def plain(value: Any) -> Any:
    """A call's argument as JSON can carry it and a binding names it: an Enum by its value."""
    if isinstance(value, enum.Enum):
        return plain(value.value)
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if isinstance(value, dict):
        return {str(k): plain(v) for k, v in value.items()}
    return str(value)


def arg_key(value: Any) -> Optional[str]:
    """An argument's value as a binding writes it: text as it is, true/false, whole numbers without
    a decimal point (as `argKey` in instruments.ts)."""
    value = plain(value)
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            return None
        return str(int(value)) if value.is_integer() else repr(value)
    if isinstance(value, (list, dict)):
        return json.dumps(value)
    return str(value)


def _number(value: Any) -> Optional[float]:
    value = plain(value)
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        n = float(value)
    except ValueError:
        return None
    return n if n == n and n not in (float("inf"), float("-inf")) else None


def targets(binding: dict, limits: Limits, method: str, args: Dict[str, Any], phase: str) -> Dict[str, float]:
    """Where a call puts the joints: `phase` "start" as it begins, "end" as it returns. Joints the
    binding does not name, a choice it does not list and a number that is not one are left alone;
    targets are kept inside the joint's limits. The same reading as `bindingTargets` in instruments.ts."""
    out = {}  # type: Dict[str, float]
    spec = (binding.get("methods") or {}).get(method) or {}
    for move in spec.get("on_start" if phase == "start" else "on_end") or []:
        sel = move.get("joint")
        if isinstance(sel, str):
            names = [sel]
        else:
            key = arg_key(args.get(sel["arg"]))
            chosen = None if key is None else sel["values"].get(key)
            names = [] if chosen is None else [chosen] if isinstance(chosen, str) else list(chosen)
        for name in names:
            if name not in limits:
                continue
            lower, upper = limits[name]
            to = move.get("to")
            if to == "lower":
                value = lower
            elif to == "upper":
                value = upper
            elif isinstance(to, (int, float)) and not isinstance(to, bool):
                value = float(to)
            else:
                n = _number(args.get(to["arg"]))
                if n is None:
                    continue
                value = n * to["scale"] + (to.get("offset") or 0)
            out[name] = min(upper, max(lower, value))
    return out


# ------------------------------------------------------------------------------ the state it keeps

class Twin:
    """One mirrored instrument: its joints, moved by the calls it is told of. Every joint starts at
    its lower limit (doors closed, the dosing module home): the driver is not asked where things are."""

    def __init__(self, name: str, model: Model, binding: dict, driver: str = ""):
        self.name = name
        self.model = model.id
        self.binding = binding
        self.driver = driver
        self.limits = model.limits(binding)
        self.joints = {joint: lower for joint, (lower, _upper) in self.limits.items()}
        self._before = {}  # type: Dict[Tuple[str, Any], Dict[str, float]]
        self._running = []  # type: List[str]

    def start(self, method: str, args: Dict[str, Any], started: Any = None) -> None:
        self._before[(method, started)] = dict(self.joints)
        self._running.append(method)
        self.joints.update(targets(self.binding, self.limits, method, args, "start"))

    def end(self, method: str, args: Dict[str, Any], started: Any = None, error: Optional[str] = None) -> None:
        before = self._before.pop((method, started), None)
        if method in self._running:
            self._running.remove(method)
        back = targets(self.binding, self.limits, method, args, "end")
        if error is not None and not back and before is not None:
            # the call failed and has nothing to undo itself: take it that the part did not move
            for joint in targets(self.binding, self.limits, method, args, "start"):
                self.joints[joint] = before[joint]
        self.joints.update(back)

    def snapshot(self) -> dict:
        return {"model": self.model, "driver": self.driver, "joints": dict(self.joints),
                "busy": self._running[-1] if self._running else None}


class Hub:
    """Every mirrored instrument of a deck, and the last call seen. Safe from any thread."""

    def __init__(self):
        self.twins = {}  # type: Dict[str, Twin]
        self.last = None  # type: Optional[dict]
        self._lock = threading.Lock()

    def clear(self) -> None:
        with self._lock:
            self.twins.clear()
            self.last = None

    def add(self, name: str, model: Model, binding: dict, driver: str = "") -> Twin:
        twin = Twin(name, model, binding, driver)
        with self._lock:
            self.twins[name] = twin
        return twin

    def event(self, name: str, event: dict) -> dict:
        """Take one observe() event for instrument `name`; returns the state to publish."""
        args = {k: plain(v) for k, v in (event.get("args") or {}).items()}
        method, phase, started = event.get("method", ""), event.get("phase", "end"), event.get("started")
        with self._lock:
            twin = self.twins.get(name)
            if twin is not None:
                if phase == "start":
                    twin.start(method, args, started)
                else:
                    twin.end(method, args, started, event.get("error"))
                self.last = {"instrument": name, "method": method, "phase": phase, "args": args, "at": time.time()}
                if event.get("error") is not None:
                    self.last["error"] = str(event["error"])
            return self._snapshot()

    def snapshot(self) -> dict:
        with self._lock:
            return self._snapshot()

    def _snapshot(self) -> dict:
        return {"format": STATE_FORMAT, "instruments": {name: twin.snapshot() for name, twin in self.twins.items()},
                "last": dict(self.last) if self.last else None}


# ----------------------------------------------------------------- seeing a call's arguments whole

def keyworded(fn: Callable) -> Callable:
    """`fn`, called with every argument by keyword and its defaults filled in.

    ivoryos_edge's `Plugin.observe` reports a call's keyword arguments only. IvoryOS itself calls
    by keyword, but a deck's own code often does not (`self.quan.open_door(MTXPRBalanceDoors.LEFT_OUTER)`),
    and an argument left out is not reported at all. Put outside the observed method, this hands it
    the whole call, so the event says which door. A function that cannot be called that way (it takes
    *args, or positional-only parameters) is returned as it is.
    """
    try:
        signature = inspect.signature(fn)
    except (TypeError, ValueError):
        return fn
    kinds = [p.kind for p in signature.parameters.values()]
    if inspect.Parameter.VAR_POSITIONAL in kinds or inspect.Parameter.POSITIONAL_ONLY in kinds:
        return fn

    def whole(args, kwargs):
        bound = signature.bind(*args, **kwargs)
        bound.apply_defaults()
        call = dict(bound.arguments)
        for name, p in signature.parameters.items():
            if p.kind is inspect.Parameter.VAR_KEYWORD:
                call.update(call.pop(name, {}))
        return call

    if inspect.iscoroutinefunction(fn):
        @functools.wraps(fn)
        async def wrapper(*args, **kwargs):
            try:
                call = whole(args, kwargs)
            except TypeError:
                return await fn(*args, **kwargs)  # a wrong call: let the method itself say so
            return await fn(**call)
    else:
        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            try:
                call = whole(args, kwargs)
            except TypeError:
                return fn(*args, **kwargs)
            return fn(**call)
    return wrapper


def bound_methods(obj: Any, binding: dict) -> List[str]:
    """The binding's methods that `obj` really has as methods (a property is never touched: reading
    one may talk to the hardware)."""
    out = []
    for name in binding.get("methods") or {}:
        static = inspect.getattr_static(obj, name, None)
        if static is None or isinstance(static, property):
            continue
        if callable(getattr(obj, name, None)):
            out.append(name)
    return out
