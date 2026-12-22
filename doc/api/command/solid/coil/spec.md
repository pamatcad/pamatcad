# Name

Coil

# Short Description

Carry a material section along a helical trajectory.

# Description

Select a Helix or supply its definition. Use a round, square, rectangular, triangular, trapezoidal or closed sketch section.

# Scope

Solid modeling in the editor, API and CLI.

# Intent

Carry a material section along a helical trajectory.

# Inputs

Select a Helix or supply its definition. Use a round, square, rectangular, triangular, trapezoidal or closed sketch section. All inputs must resolve uniquely in the same scene.

# Parameters

Set positive section dimensions and final scale in percent (default 100). Align normal to the path or in the axial plane, rotate the section, then position it inside, centered or outside the path. Default to a centered, normal section and a new body. Use the existing solid result modes and target selection. Formula inputs follow document units. Numeric API lengths use mm and angles use degrees.

# Preview, results and effects

Preview and Apply evaluate the same geometry. Apply creates or edits one timeline entry. Cancel discards the preview.

Preview returns `helicalGuide` with the evaluated path frame, endpoints and placed section frame. Linked paths and sketch sections retain their source dimensions.

# Topology and references

Preserve section and path ancestry through Boolean operations.

# Errors

InvalidParameter for invalid input. Reject invalid geometry atomically, retaining committed state.

# Test cases

Check inline and linked path grips, section rotation and placement, and formula edits.

Check cutting a cylindrical wall with a referenced Helix, circular wire volume, placement, built-in and sketch profiles, taper, holes, both hands, overlap rejection and Boolean results. Verify editor picking, preview, cancel, edit, undo, dependencies, stable references, save/open, CLI repeatability, native and WebAssembly execution.

# History

Implemented `solid.coil` using the shared curve and solid sweep kernels.
