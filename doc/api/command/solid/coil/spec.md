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

Coil display previews start at quality D and share a 50,000-triangle limit across the result bodies. A complete preview of at most 12,500 triangles moves up one level on the next edit. Oversized bodies retry at coarser settings, with an edge-only fallback. Repeated reads keep the same quality. Apply and export use their normal settings.

# Topology and references

Preserve section and path ancestry through Boolean operations.

# Errors

InvalidParameter for invalid input. Reject invalid geometry atomically, retaining committed state.

# Test cases

Check initial quality, promotion on the next edit, repeated reads, discard and restart, a thin wire exceeding the initial limit, multiple cut targets, and full-quality display after Apply. Verify unchanged volumes and edge references.

Check full-length constant-pitch, centered round and trapezoidal Coils against reference volumes, face counts, preview, commit and replay. Cover axial and normal orientations. The ideal clearance bound alone never authorizes an output. Require a fitted-wall and cap check or full intersection validation.

On the default 20 mm diameter, 3 mm pitch, 15 mm high Coil, widen a 1 mm high rectangle through 2.68, 2.70 and 2.85 mm. Check clearance at 2.864 mm, overlap at 2.865 and 3.25 mm in normal orientation, and recovery on narrowing. Verify 3.25 mm clears in axial orientation. Check the drag, Apply and replay.

Opt-in native benchmark: compare against full validation for round and trapezoidal sections, both orientations, tight gaps, overlaps and unsupported paths. Check fallback and unchanged preview state.

On a 2 mm diameter helix at 3 mm pitch with 1.6 mm round wire, the ideal bound passes but the fit is inconclusive. Preserve the full check and its work-limit error.

Check inline and linked path grips, section rotation and placement, and formula edits.

Check cutting a cylindrical wall with a referenced Helix, circular wire volume, placement, built-in and sketch profiles, taper, holes, both hands, overlap rejection and Boolean results. Verify editor picking, preview, cancel, edit, undo, dependencies, stable references, save/open, CLI repeatability, native and WebAssembly execution.

# History

Implemented `solid.coil` using the shared curve and solid sweep kernels.
