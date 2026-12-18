import math

import pytest

import ur_arm
from fakes import FakeRobotiq, fake_rtde
from ur_arm import GripperError, MoveError, RobotiqGripper, Tray, URArm, offset, parse_script

A1 = [0.4, 0.1, 0.05, 0.0, 3.14, 0.0]

SCRIPT = """
def prog():
  global Home_p=p[.1, -.2, .3, 0, 3.1416, 0]
  global Home_q=[0.0, -1.57, 1.57, -1.57, -1.57, 0.0]
  global flags=[True, False, True, False, True, False]
  global Plate_A1_p=p[0.4, 0.1,
     0.05, 0, 3.14, 0]
  movej(Home_q, a=1.4, v=1.05)
end
"""


# ------------------------------------------------------------------------------- .script


def test_a_script_gives_its_poses_and_joint_angles_and_nothing_else():
    points = parse_script(SCRIPT)
    assert points.poses == {"Home_p": [0.1, -0.2, 0.3, 0, 3.1416, 0], "Plate_A1_p": A1}
    assert points.joints == {"Home_q": [0.0, -1.57, 1.57, -1.57, -1.57, 0.0]}


# --------------------------------------------------------------------------------- trays


def test_taught_corners_place_every_well_of_a_tray_at_an_angle_and_not_level():
    turn = math.radians(30)
    along_row = (0.009 * math.cos(turn), 0.009 * math.sin(turn), 0.002 / 11)
    down_col = (-0.009 * math.sin(turn), 0.009 * math.cos(turn), 0.0)
    a12 = [A1[i] + 11 * along_row[i] for i in range(3)] + A1[3:]
    h1 = [A1[i] + 7 * down_col[i] for i in range(3)] + A1[3:]

    tray = Tray(A1, rows=8, cols=12, row_end=a12, col_end=h1)

    h12 = tray.pose("H12")
    assert h12[:3] == pytest.approx([A1[i] + 11 * along_row[i] + 7 * down_col[i] for i in range(3)])
    assert h12[3:] == A1[3:]
    assert tray.pose("A12") == pytest.approx(a12)
    assert tray.pose("H1") == pytest.approx(h1)
    assert tray.at(13) == pytest.approx(tray.pose("B2"))  # numbered row by row
    assert len(tray.wells) == 96 and tray.wells[:3] == ["A1", "A2", "A3"]


def test_pitch_steps_columns_along_base_x_and_rows_along_base_y():
    tray = Tray(A1, rows=2, cols=3, pitch=(0.01, 0.02))
    assert tray.pose("B3") == pytest.approx([0.42, 0.12, 0.05, 0.0, 3.14, 0.0])


def test_a_tray_refuses_what_it_cannot_place():
    with pytest.raises(ValueError, match=r"row_end \(the pose of well A3\)"):
        Tray(A1, rows=2, cols=3, col_end=A1[:2] + [0.06] + A1[3:])
    with pytest.raises(ValueError, match="same point as A1"):
        Tray(A1, rows=1, cols=2, row_end=A1)
    with pytest.raises(ValueError, match="1 to 26 rows"):
        Tray(A1, rows=27, cols=1)
    tray = Tray(A1, rows=2, cols=3, pitch=(0.01, 0.02))
    for well in ("C1", "A4", "a1", "A0", "1A", ""):
        with pytest.raises(ValueError, match="A1 to B3"):
            tray.pose(well)
    assert Tray(A1, rows=1, cols=1).pose("A1") == A1


def test_offset_moves_along_the_base_axes_and_keeps_the_orientation():
    assert offset(A1, dz=0.02) == pytest.approx([0.4, 0.1, 0.07, 0.0, 3.14, 0.0])
    with pytest.raises(ValueError, match="six finite numbers"):
        offset([0, 0, 0], dz=1)


# ----------------------------------------------------------------------------------- arm


@pytest.fixture
def robot(monkeypatch):
    control, receive, made = fake_rtde()
    monkeypatch.setattr(ur_arm, "_rtde", lambda: (control, receive))
    return made


def test_moves_go_to_movej_and_movel_at_the_default_speed_scaled_down(robot):
    arm = URArm("10.0.0.5")
    arm.move_joints([0, -1.57, 1.57, -1.57, -1.57, 0], speed_factor=0.5)
    arm.move_linear(A1)
    assert robot["control"].host == "10.0.0.5"
    assert robot["control"].calls == [
        ("moveJ", [0, -1.57, 1.57, -1.57, -1.57, 0], 0.25, 0.8),
        ("moveL", A1, 0.1, 0.5),
    ]
    assert arm.current_pose() == [0.1, -0.2, 0.3, 0.0, 3.14, 0.0]


def test_nothing_moves_outside_the_safety_limits_or_above_the_default_speed(robot):
    arm = URArm("10.0.0.5")
    robot["control"].within_limits = False
    with pytest.raises(MoveError, match="outside the robot's safety limits"):
        arm.move_linear(A1)
    robot["control"].within_limits = True
    with pytest.raises(ValueError, match="at most 1"):
        arm.move_linear(A1, speed_factor=1.5)
    assert robot["control"].calls == []


def test_a_move_the_robot_does_not_finish_is_an_error(robot):
    arm = URArm("10.0.0.5")
    robot["control"].succeeds = False
    with pytest.raises(MoveError, match="did not finish the linear move"):
        arm.move_linear(A1)


def test_a_dropped_connection_is_reopened_before_moving(robot):
    arm = URArm("10.0.0.5")
    robot["control"].connected = False
    arm.move_linear(A1)
    assert [c[0] for c in robot["control"].calls] == ["reconnect", "moveL"]


def test_simulation_needs_no_ur_rtde_and_remembers_the_last_move(monkeypatch):
    monkeypatch.setattr(ur_arm, "_rtde", lambda: pytest.fail("simulation must not load ur_rtde"))
    arm = URArm("anything", simulate=True)
    arm.move_linear(A1)
    assert arm.current_pose() == A1 and arm.current_joints() is None
    arm.move_joints([0] * 6)
    assert arm.current_joints() == [0] * 6 and arm.current_pose() is None


# ------------------------------------------------------------------------------- gripper


def test_the_first_move_activates_the_gripper_then_closing_stops_on_the_object():
    fake = FakeRobotiq(active=False, obstacle=180)
    gripper = RobotiqGripper("127.0.0.1", port=fake.port)
    assert gripper.close() is True
    assert gripper.position() == pytest.approx(180 / 255)
    assert gripper.object_detected() is True
    sets = [line for line in fake.lines if line.startswith("SET")]
    assert sets == ["SET ACT 0 ATR 0", "SET ACT 1 ATR 0", "SET POS 255 SPE 255 FOR 128 GTO 1"]

    assert gripper.open() is False  # reached fully open, nothing in the way
    assert gripper.position() == 0
    assert sum(line.startswith("SET ACT") for line in fake.lines) == 2  # activated once


def test_speed_and_force_are_fractions_like_the_position():
    fake = FakeRobotiq(active=True)
    gripper = RobotiqGripper("127.0.0.1", port=fake.port, speed=0.2)
    gripper.move(0.65, force=1.0)
    assert "SET POS 166 SPE 51 FOR 255 GTO 1" in fake.lines
    with pytest.raises(ValueError, match="fraction from 0 to 1"):
        gripper.move(65)


def test_a_gripper_that_never_stops_moving_is_an_error_naming_its_fault_code():
    fake = FakeRobotiq(active=True, stuck=True)
    gripper = RobotiqGripper("127.0.0.1", port=fake.port, timeout=0.2)
    with pytest.raises(GripperError, match=r"did not finish moving within 0.2 s \(fault code 0\)"):
        gripper.close()


def test_a_simulated_gripper_connects_to_nothing():
    gripper = RobotiqGripper("nowhere", simulate=True)
    assert gripper.close(0.4) is False and gripper.position() == 0.4
