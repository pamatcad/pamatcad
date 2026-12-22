# Name

Thread

# Short Description

Form a modeled internal or external thread, or keep a cosmetic annotation.

# Description

Select a cylindrical or conical face. Choose a built-in family and dimensions. Nominal size tables and parametric profiles are distinguished. The 45° printing series requires matching parts.

# Scope

Solid modeling in the editor, API and CLI.

# Intent

Form a modeled internal or external thread, or keep a cosmetic annotation.

# Inputs

Select an uninterrupted cylindrical or conical wall with two complete circular ends. The face normal determines internal or external threading. Resolve one face in the same scene.

Use `solid.thread.catalog` for built-in dimensions in millimeters. ISO metric, DIN and GB/T use the same nominal series. The Unified families include UNC, UNF, UNEF and constant pitch. These nominal size pairs come from [threadlib](https://github.com/adrianschlatter/threadlib) under its [BSD license](https://github.com/adrianschlatter/threadlib/blob/develop/LICENSE).

BSW, BSF, BSPP, BSPT, NPT, NPTF, ACME and Tr have selected nominal sizes. Square, buttress, circular and Gothic ball grooves use dimensional parameters. The 45° printing series needs a matching counterpart. The catalog describes basic geometry. It excludes tolerance classes, pipe gauge allowances and seal qualification. NPTF uses the NPT base form.

# Parameters

- Use positive diameter and pitch, 1–32 starts, and a span of up to 400 pitches within the wall. Lead equals pitch times starts. The default is one right-hand start over the full length. Reverse changes the reference end. Angles use degrees and lengths use mm for numeric API inputs. Formulas use document units.
- `match` adapts the blank to the nominal crest, `preserve` uses the selected radius, and `reject` requires a match within 0.00001 mm. Cone slope follows the wall. BSPT, NPT and NPTF on a cylinder use 1 in 16 diameter taper.
- Positive print clearance removes material normal to each line in the axial section. Positive individual flank, crest and root offsets add material. Radial offset always increases radius. The minimum crest width can truncate a pointed tip. Apply tangent root and crest radii after compensation, optionally per corner. Reject overlapping fillets and collapsed sections.
- Ball grooves use ball diameter, ball-center diameter, groove radius and, for Gothic arcs, contact angle. Clearance enlarges the groove. These axial-section models omit ball return paths and load analysis.
- Each end accepts straight, automatic or explicit chamfer, rounded, runout or relief. Automatic chamfer applies at a free axial extremity. Default depth is 0.65 pitch and chamfer angle is 45°. Runout fades groove depth. Relief removes the teeth and cuts an additional 0.1 pitch below the root.

# Preview, results and effects

Preview and Apply evaluate the same geometry. Apply creates or edits one timeline entry. Cancel discards the preview.

Preview returns `helicalGuide` with the oriented start frame and endpoints on the major diameter. Pitch measures adjacent teeth even for multiple starts.

# Topology and references

Preserve body identity and surviving source faces. Distinguish generated flanks, crests, roots and rounded transitions. Cosmetic output leaves the solid unchanged.

# Errors

InvalidParameter for invalid input. The trimmed cutter must be one valid solid of positive volume. A modeled thread must retain faces from the helical profile. Reject invalid geometry atomically, retaining committed state.

# Test cases

Check reversed and offset guides, manual sizing from a catalog entry, and length grips only for partial threads.

For a full-length, single-start M16×2 thread with zero clearance, check right-handed bores of length 6, 10, 10.5, 19.5, 20, 20.5 and 21 mm, a left-handed 20 mm bore and a 20 mm shaft. Verify the actual helical edges, handedness and diameter range (13.83494–16 mm) in preview and after Apply. Check the 20 mm right-handed bore after replay and STEP import. A smooth preparation cylinder must fail these checks.

Check external and internal cuts, mating sections, printing profile, independent offsets and rounding, excessive clearance, invalid diameters, multiple starts, left hand, long and short runs, end treatments, tapered threads, ball grooves, cosmetic mode, STEP round trip and catalog lookups. Verify editor picking, preview, cancel, edit, undo, dependencies, stable references, save/open, CLI repeatability, native and WebAssembly execution.

# History

Split the cutter backing into half-turn faces to prevent coincident corners from breaking the trimmed boundary.

Implemented `solid.thread` and `solid.thread.catalog`. The printing adjustments and section comparison draw on [ScanRuler](https://github.com/CNCKitchen/scanruler). User-defined thread libraries are deferred.
