# Name

Guided Chain

# Short Description

Wrap rigid links around two equal pitch wheels.

# Description

Choose the driver and idler revolute joints. Select link Parts in pin order. Enter the pin spacing and tooth count. Drive the first wheel to circulate the links. Use a 1:1 Motion Link to turn the idler too.

# Scope

Planar kinematic guide. Tooth geometry, friction, tension and slack do not prescribe motion.

# Intent

Maintain exact pin spacing on both straight runs and through entry and exit at the wheels.

# Inputs

Select two distinct active revolute joints with fixed B references and parallel axes pointing in the same direction. Each ordered link must be a separate movable top-level occurrence. Its local origin is the pin midpoint. X points to the next pin, Z along the axle. Use the same link frame for every shoe.

# Parameters

`assembly.guidedChain` accepts joint IDs `driver` and `idler`, ordered occurrence `paths`, a positive length `pitch` and an even integer `teeth` of at least four. Optional `offset` moves the guide along the driver axis. Optional angular `phase` advances the chain relative to the driver. Both default to zero. Optional `name` and `suppressed` follow Joint.

The center distance perpendicular to the axes must equal a whole number of pitches within 0.000001 mm. The required link count is twice that number plus the tooth count. At zero phase and zero rotation the first link starts at the idler and heads toward the driver on the lower run when viewed along positive Z with the driver on the right.

# Preview, results and effects

Set each occurrence placement from its two pins. A positive tooth step advances every link by one station. One large drive and incremental drives must agree. Keep the guide out of solid geometry. Stop and Detect check the actual solids.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject incompatible spacing, axes, count, joint references, repeated paths and links already controlled by another guide. No partial edits.

# Test cases

Test ordered preselection and range selection, preview, timeline editing, suppression, invalid tooth count, one pitch in Drive, half pitch, reverse, seam continuity, a full circuit, repeated turns, interference with a stop, undo and save/reopen. Verify shared pins, fixed length, normal orientation, and axial offset. Build a grounded plate with a 12-tooth driver, idler, two linked rollers, 144 mm span, 12 mm pitch and 36 shoes. Verify a marked shoe at 30°, 360° and 1080°. Test native and WebAssembly. Include the shared checks.

# History

Initial equal-wheel guide.
