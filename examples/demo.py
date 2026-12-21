"""Demo build123d script for the web editor."""
from build123d import *
from ocp_vscode import show

length, width, thickness = 80.0, 60.0, 10.0

with BuildPart() as plate:
    Box(length, width, thickness)
    Cylinder(radius=width / 4, height=thickness, mode=Mode.SUBTRACT)
    with Locations(plate.faces().sort_by(Axis.Z)[-1]):
        with GridLocations(length - 15, width - 15, 2, 2):
            CounterBoreHole(radius=3, counter_bore_radius=5, counter_bore_depth=3)
    fillet(plate.edges().filter_by(Axis.Z), radius=5)

with BuildLine() as path:
    Spline((0, 0, 20), (20, 10, 40), (40, -10, 30), (60, 0, 50))

print(f"volume: {plate.part.volume:.1f} mm³")
show(plate, path, names=["plate", "spline"], colors=["orange", "cyan"])
