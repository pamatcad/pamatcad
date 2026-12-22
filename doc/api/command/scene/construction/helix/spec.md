# Name

Helix

# Short Description

Create a selectable spatial construction curve.

# Description

Use an axis and diameter, a circular edge or cylindrical face, or a closed planar sketch boundary. The profile origin is the winding axis. Custom contours advance by distance along the contour.

# Scope

Construction geometry in the editor, API and CLI.

# Intent

Create a selectable spatial construction curve.

# Inputs

Use an axis and diameter, a circular edge or cylindrical face, or a closed planar sketch boundary. The profile origin is the winding axis. Custom contours advance by distance along the contour. All inputs must resolve uniquely in the same scene.

# Parameters

Supply two of positive pitch, axial height and turns, or pitch and a perpendicular limiting plane. Fractional turns are allowed up to 400. Variable pitch uses 2–512 stations with strictly increasing turns starting at zero. Pitch varies linearly with turns. Integrate it to obtain height.

Start angle and offset set phase and axial position. A start point establishes the phase reference and axial datum. Reversing the axis preserves the chosen handedness. Define a cone by either a positive end diameter or a taper angle below 90° in magnitude. Contour scale is a positive percentage. Formula inputs follow document units. Numeric API lengths use mm and angles use degrees.

# Preview, results and effects

Preview and Apply evaluate the same geometry. Apply creates or edits one timeline entry. Cancel discards the preview.

# Topology and references

One construction curve, identified by scene and producer, usable by Coil, Sweep, Loft rails, Pattern and point or plane at path. Display samples are never modeling inputs.

# Errors

InvalidParameter for invalid input. Reject invalid geometry atomically, retaining committed state.

# Test cases

- Check the two diameter grips, pitch, height and conical end diameter. Change axis and extent, verify only editable dimensions have grips, then apply and reopen.

Check handedness, fractional turns, reversed and tilted axes, pitch stations, taper, closed contour, start point and plane limits. Check path consumers and parameter edits. Verify editor picking, preview, cancel, edit, undo, dependencies, stable references, save/open, CLI repeatability, native and WebAssembly execution.

# History

Implemented `scene.construction.helix` with a reusable curve reference.
