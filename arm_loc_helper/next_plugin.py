"""The editor as a page in ivoryos-next (`pip install "arm-loc-helper[edge]"`), and a live twin of
the deck's instruments in it.

    import ivoryos_edge
    from arm_loc_helper.next_plugin import plugin

    ivoryos_edge.run(__name__, plugins=[plugin])

The page is static (built from the Vite source with `npm run build`). The controller it exports is
what the deck runs, as an ordinary instrument.

The live twin: an instrument on the page that is drawn from a model (the XPR balance) moves when the
deck's own instrument is called. When the deck starts, every instrument whose class has a driver
binding among the packaged models (`static/instruments/<model>/bindings/`, see `twin.py`) is
watched with `Plugin.observe`; each call of a bound method, as it starts and as it returns, moves
the model's joints as the binding says, and the whole state is published to the page
(`/plugins/arm_loc_helper/events`, and `GET api/twin`). Nothing is asked of the hardware: the joints
start closed and home, and follow the calls from there.

A deck whose instrument is its own class around the driver says which object to watch, before
`run()`:

    from arm_loc_helper.next_plugin import mirror, plugin

    balance = Balance(host)                       # the deck's class; IvoryOS shows it as "balance"
    mirror("balance", balance.quan)               # the MTXPRBalance inside it, which has a binding

or gives a binding for its own class: `mirror("balance", binding="balance.binding.json")`.
"""
import json
from typing import Any, Optional, Union

from ivoryos_edge.plugins import Plugin

from . import twin as _twin

plugin = Plugin("Arm Location Helper", id="arm_loc_helper", page="static", placement="tab", icon="move-3d")

hub = _twin.Hub()
_asked = {}  # instrument name -> (the object to watch or None, a binding or None), from mirror()
report = []  # what was and was not mirrored when the deck started: [{"instrument", "mirrored", "detail"}]


def mirror(name: str, driver: Any = None, *, binding: Optional[Union[str, dict]] = None) -> None:
    """Mirror the deck's instrument `name` on the page. Call it before the edge starts.

    driver   the object whose methods the binding names, when that is not the instrument itself:
             the driver a deck's own class keeps inside it. It must be the live object the deck
             built, never a second one.
    binding  a binding (a path to a JSON file, or the dict) for a class that has none packaged.
             Its "instrument" names the packaged model it moves.
    """
    if isinstance(binding, str):
        with open(binding) as f:
            binding = _twin.check_binding(json.load(f), binding)
    elif binding is not None:
        binding = _twin.check_binding(binding)
    _asked[name] = (driver, binding)


def _watch(name: str, obj: Any, model: _twin.Model, binding: dict) -> None:
    methods = _twin.bound_methods(obj, binding)
    driver = "%s.%s" % (type(obj).__module__, type(obj).__name__)
    hub.add(name, model, binding, driver)

    def on_call(event: dict) -> None:
        plugin.publish(hub.event(name, event))

    plugin.observe(obj, on_call, methods=methods, starts=True)
    # observe() reports keyword arguments only: hand it every call whole (twin.keyworded says why)
    for method in methods:
        setattr(obj, method, _twin.keyworded(getattr(obj, method)))
    missing = sorted(set(binding.get("methods") or {}) - set(methods))
    report.append({"instrument": name, "mirrored": True, "detail": "%s as %s: %s%s" % (
        driver, model.id, ", ".join(methods) or "no bound method found",
        " (not on this object: %s)" % ", ".join(missing) if missing else "")})


@plugin.on_start
def _start(instruments: dict) -> None:
    hub.clear()
    del report[:]
    models = _twin.load_models()
    for name, obj in instruments.items():
        driver, binding = _asked.get(name, (None, None))
        target = obj if driver is None else driver
        try:
            if binding is not None:
                model = models.get(binding["instrument"])
                if model is None:
                    raise ValueError("its binding is for the model %r, which is not packaged (%s)"
                                     % (binding["instrument"], ", ".join(sorted(models)) or "none"))
                _watch(name, target, model, binding)
                continue
            found = _twin.find_binding(models, target)
            if found:
                _watch(name, target, *found)
            elif name in _asked:
                raise ValueError("no packaged binding is written for %s" % type(target).__name__)
        except Exception as e:  # one instrument that cannot be mirrored must not stop the others
            report.append({"instrument": name, "mirrored": False, "detail": "%s: %s" % (type(e).__name__, e)})
    for name in sorted(set(_asked) - set(instruments)):
        report.append({"instrument": name, "mirrored": False, "detail": "the deck has no instrument of that name"})
    for line in report:
        print("Arm Location Helper: %s %s (%s)" % (
            "mirrors" if line["mirrored"] else "does not mirror", line["instrument"], line["detail"]))
    plugin.publish(hub.snapshot())


@plugin.router.get("/api/twin")
def twin_state() -> dict:
    """Every mirrored instrument's joints, as last published; `report` says what was mirrored and why not."""
    return dict(hub.snapshot(), report=list(report))
