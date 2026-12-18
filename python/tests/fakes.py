"""Stand-ins for ur_rtde and the Robotiq URCap, so the runtime is tested without a robot."""

import socket
import threading
from types import SimpleNamespace


class FakeControl:
    def __init__(self, host):
        self.host = host
        self.calls = []
        self.connected = True
        self.within_limits = True
        self.succeeds = True

    def isConnected(self):
        return self.connected

    def reconnect(self):
        self.calls.append(("reconnect",))
        self.connected = True
        return True

    def isJointsWithinSafetyLimits(self, q):
        return self.within_limits

    def isPoseWithinSafetyLimits(self, pose):
        return self.within_limits

    def moveJ(self, q, speed, acceleration):
        self.calls.append(("moveJ", list(q), speed, acceleration))
        return self.succeeds

    def moveL(self, pose, speed, acceleration):
        self.calls.append(("moveL", list(pose), speed, acceleration))
        return self.succeeds

    def disconnect(self):
        self.calls.append(("disconnect",))


class FakeReceive:
    def __init__(self, host):
        self.host = host

    def getActualQ(self):
        return [0.0, -1.57, 1.57, -1.57, -1.57, 0.0]

    def getActualTCPPose(self):
        return [0.1, -0.2, 0.3, 0.0, 3.14, 0.0]

    def disconnect(self):
        pass


def fake_rtde():
    """(rtde_control, rtde_receive) look-alikes; .made holds the last objects built."""
    made = {}

    def control(host):
        made["control"] = FakeControl(host)
        return made["control"]

    def receive(host):
        made["receive"] = FakeReceive(host)
        return made["receive"]

    return SimpleNamespace(RTDEControlInterface=control), SimpleNamespace(RTDEReceiveInterface=receive), made


class FakeRobotiq:
    """The URCap's socket: SET <name> <value> ... -> ack, GET <name> -> <name> <value>.

    The fingers stop on an object at ``obstacle`` when closing past it. ``stuck`` keeps them
    moving forever. Every line received is kept in ``lines``.
    """

    def __init__(self, active=False, obstacle=None, stuck=False):
        self.state = {"ACT": 1 if active else 0, "STA": 3 if active else 0, "POS": 0, "PRE": 0,
                      "OBJ": 3, "FLT": 0, "GTO": 0, "SPE": 0, "FOR": 0, "ATR": 0}
        self.obstacle = obstacle
        self.stuck = stuck
        self.lines = []
        self._target = None
        self._server = socket.socket()
        self._server.bind(("127.0.0.1", 0))
        self._server.listen(1)
        self.port = self._server.getsockname()[1]
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self):
        conn, _ = self._server.accept()
        buffer = b""
        with conn:
            while True:
                data = conn.recv(1024)
                if not data:
                    return
                buffer += data
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    conn.sendall(self._answer(line.decode().strip()).encode() + b"\n")

    def _answer(self, line):
        self.lines.append(line)
        words = line.split()
        if words[0] == "SET":
            pairs = {name: int(value) for name, value in zip(words[1::2], words[2::2])}
            requested = pairs.pop("POS", None)  # SET POS is a request; GET POS is where the fingers are
            self.state.update(pairs)
            if "ACT" in pairs:
                self.state["STA"] = 3 if pairs["ACT"] == 1 else 0
            if requested is not None and self.state["GTO"] == 1:
                self.state["PRE"] = self._target = requested
                self.state["OBJ"] = 0
            return "ack"
        name = words[1]
        if name == "OBJ" and self.state["OBJ"] == 0 and self._target is not None and not self.stuck:
            self._finish()  # report "moving" once, then where the fingers ended up
            return "OBJ 0"
        return f"{name} {self.state[name]}"

    def _finish(self):
        target, self._target = self._target, None
        if self.obstacle is not None and target > self.obstacle:
            self.state["POS"], self.state["OBJ"] = self.obstacle, 2
        else:
            self.state["POS"], self.state["OBJ"] = target, 3
