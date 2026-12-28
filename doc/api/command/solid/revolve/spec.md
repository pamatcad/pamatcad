# Name

Revolve

# Short Description

Rotate closed profiles around a straight axis to create or modify solids.

# Description

Select a completed sketch, closed regions from one sketch, or distinct coplanar faces including their holes, then select a scene construction axis, a legacy global X/Y/Z axis, a straight sketch line (including construction geometry), or a straight body edge. The axis must lie in the profile plane. Profile geometry may touch or lie along the axis, but may not cross it. Construction geometry does not form a profile. Intersecting sketch curves may divide a profile into valid selectable regions; validation uses their trimmed boundaries. Self-crossing source curves and closed source contours contributing to the selection, and overlapping revolved profile volumes, are rejected rather than repaired or merged. Unrelated unselected contours do not invalidate the selected region.

Choose **Full circle**, **To object**, or **Partial**. Full circle always rotates 360° and has no angle settings. To object accepts a body or an individual bounded face and stops at first contact in the chosen direction within one revolution; the reverse-direction icon reverses that direction. It fails if the object cannot be reached or the profile already touches/intersects it at the start. Multiple profiles use one shared stopping angle: the first contact of any profile.

Partial supports One side, Two sides, and Symmetric. Angles accept signed formulas and named parameters; negative angles reverse their sweep without a Flip control. Two sides measures each angle in its respective opposite direction: both negative angles reverse both sides; opposite signs would overlap and are rejected. Symmetric interprets the angle magnitude as either Total angle or Half-angle, with its sign choosing the handle's side. Zero angles are invalid and the total sweep magnitude must be no more than 360°. The normal shared formula magnitude limits also apply. Legacy saved Partial `direction` values remain supported; the editor converts them to signed formulas without losing bindings or implicit units.

Result modes, target selection, automatic resolution, and body identity follow [Extrude](../extrude/spec.md). Auto resolves to New body for disjoint geometry, Join for contact without penetration, and Cut for penetration. Intersect requires explicit selection. Overlap with existing Boolean target bodies is allowed; self-overlap and overlap between generated profile volumes are not.

Preview uses the same validation and geometry as Apply. Invalid previews and commands leave bodies and timeline unchanged. Timeline → right-click → Edit restores every input and formula at the feature's input boundary; Apply replaces the feature and recomputes dependent features atomically. Cancel restores the previous state.

# Scope

Solid modeling; closed sketch profiles only.

# Intent

Create rotational solids and rotational cuts with an editable, dependency-tracked command.

# Inputs

The input and overlap rules are defined in Description. Geometric references belong to one scene. A sketch input includes all its regions; explicit region inputs must be distinct. The limiting object and Boolean target selection are independent. A body-edge axis retains its supporting face references and direction; missing, curved, or ambiguous successors raise an axis-reference error instead of using another edge index.

Construction axes are scene objects with an `AxisRef` (`sceneId`, `id`), name, origin and unit direction. Each scene exposes an extensible `construction.axes` collection and `construction.builtin.axes.x/y/z` references. Revolve accepts `{type: "construction", axis: AxisRef}`; references are validated against their scene and resolved from its collection. The built-in axes have deterministic IDs and survive timeline rollback, branch switching and replay. Legacy global inputs resolve to the same objects. Axis references and geometry participate in dependency queries and evaluation cache keys.

# Parameters

`profile`, `axis`, `parameters.extent`, optional `parameters.mode`, and optional `targets`. The extent is a tagged union: `fullCircle`; `toObject` with `object` and optional `direction`; or `partial` with `sides`, `angle1`, optional `angle2`, `symmetricAngle`, and `direction`. Only applicable fields are accepted. Full circle is the default. UI defaults to Auto; the API defaults to New body, consistent with Extrude.

# Preview, results and effects

The result contains new, affected, and removed solids. The saved operation retains the chosen extent, formula bindings, resolved axis, resolved sweep angle, and Auto result. Sketch, axis, limiting object, target-body query, and formula dependencies participate in selective recomputation, branches, parameter highlighting, and replay. The source sketch is hidden after Apply, as for Extrude.

# Topology

Start/end caps exist only for partial revolutions. A full turn has no artificial caps. Revolve unites adjacent selected regions on the same side of the axis before sweeping. Disconnected regions remain separate and sweeps on opposite sides still undergo overlap validation. Adjacent faces on the same surface merge where possible. Swept faces retain their source sketch-edge origins through cleanup and Boolean operations. Existing face references can support downstream sketches. Body identity follows Extrude's existing rules.

# Topology and references

Persistent identity and its regression requirements follow [Face references](../../../../dev/face-references.md).

See Topology. Face selectors use `startCap`, `endCap1`, `endCap2`, `sideFaces1`, and `sideFaces2`, following Extrude's selector semantics; full-turn cap queries return no faces. Unavailable references are reported in timeline recomputation diagnostics.

# Errors

`INVALID_PARAMETER`: invalid axis, out-of-plane axis, invalid angle or fields, self-crossing contour, axis-crossing region, unreachable/already-touching limit, generated-volume overlap, invalid solid, or Boolean operation with no effect. `NOT_FOUND`: missing source geometry. Ambiguous saved axes report a clear error. Failed evaluation never publishes partial results.

# Test cases

- Revolve one or more coplanar faces including an annulus. Check cap queries, volume, editing, dependencies, CLI replay and reload. Reject duplicates, curved faces and different planes.

- Revolve a rectangle with a split straight side about an in-plane construction axis. Check volume, the merged cylindrical wall and its face identity after replay. Exercise construction axis selection from the viewport and from preselection.

- Edit a revolve of rectangle (2,0)–(5,10) about Y using two-sided formulas `turn` / `turn * 2`, and repeat with both formulas negated. After Apply, change `turn` from 30° to 20°: retain both parameter dependency edges and update volume from 52.5π to 35π. Recalculate and repeated replay must retain 35π.
- Exercise the shared [face-reference regression cases](../../../../dev/face-references.md), including semantic geometry after reopen/rebuild and restored viewport selection.

- Revolve an XY rectangle (0,0)–(5,10) about Y: cylinder volume 250π, no full-turn caps. Rectangle (2,0)–(5,10): hollow cylinder volume 210π. Circle centered (5,0), radius 2 about Y: torus volume 40π². Repeat using the public command stream and compare volumes, effects, and references.
- Partial 90°, reversed −90°, two sides 30°/60°, symmetric total 90° and half 45° produce quarter-cylinder volume 62.5π. Verify cap positions, formulas, and full-turn boundary handling. Reject zero, over-360° total, incompatible fields, invalid units, and oversized expressions atomically; correction succeeds.
- Negative two sides −30°/−60° and symmetric total −90°/half −45° preserve the expected volume and reverse the corresponding cap orientation. Reject mixed-sign two sides and zero side 2 atomically. Replay signed formulas, and edit legacy flipped one-/two-sided features into signed formulas with unchanged geometry. Drag across zero in both directions; panel/canvas values and the actual cap must agree without changing the picked axis orientation.
- Select whole sketches, individual/multiple regions, construction-line axes, another sketch's straight axis, global axes, and straight body edges. Check all sketch planes. Reject missing, curved, zero-length, out-of-plane, mixed-scene, duplicate-region and incomplete inputs. Rebuild a body-edge axis after an upstream size change, and reject ambiguous/lost successors without silently picking another edge.
- Reject a bow-tie contour, a self-crossing spline, a profile crossing the axis, and two profiles whose revolved volumes overlap. Accept axis-boundary contact, holes, disjoint generated solids, and construction lines crossing a valid profile.
- Rectangle/divider regression: rectangle (2,0)–(8,10) with an ordinary line (5,−3)–(5,13) has two valid regions. About Y, their individual full-turn volumes are 210π and 390π. Explicit combined regions and whole-sketch selection each create one 600π body with no divider wall. Partial turns share a single end cap across both regions. About the divider each region produces 90π, but selecting both fails for generated-volume overlap. Check preview/Apply agreement, unchanged history on preview/failure, feature editing and repeatable replay. A divider from corner (2,0) through opposite corner (8,10) to (11,15) also works, with Y-axis volumes 240π and 360π. Original sketch curves remain intact.
- Editor rectangle/divider regression: click one region in the viewport, pick the ordinary dividing line as Axis, and verify a ready preview and committed 90π solid.
- A bow-tie remains invalid when selecting one of its regions, selecting the whole sketch, or attaching an open line at a corner. An unrelated valid rectangle in the same sketch remains usable. Preserve self-crossing-spline, holes and generated-overlap rejection through native and WASM validation.
- To object: revolve to a bounded face and a body at known 90° and flipped 270° contact angles. Check curved limits, tangential contact, limits outside the radial/axial reach, a face whose infinite supporting plane is reachable but bounded face is not, initial contact/penetration, and multiple profiles sharing the earliest contact angle. Preview and commit agree; changed limits recompute the angle.
- Verify Auto New/Join/Cut, explicit Join/Cut/Intersect, selected-target scope, split/consumed bodies, no-effect errors, and existing body IDs. Check generated overlap before Boolean subtraction could hide it.
- Preview leaves committed geometry/history unchanged; Cancel clears overlays. Edit early and final Revolve features, preserve formulas and IDs, rebuild dependents, and recover from invalid edits. Test parameter rename/removal, dependency highlighting, axis/limit dependencies, selective recomputation, stale branches and save/replay.
- Editor: all three extent modes, conditional side controls, both limit pick types, axis picking, formulas/autocomplete, signed sweep dragging, tooltips/illustration, compact window, Apply/Cancel, document switching and timeline right-click Edit. Test rapid previews and invalid-input recovery. Verify web and desktop builds and generated product documentation.
- Check the axis, pivot and profile guide in a valid preview. Only Partial shows the graduated ring. Symmetric reflects the sweep with a passive endpoint. In Two sides, both grips remain accessible at a combined 360°. Check edge-on dragging, keyboard adjustment, formula restoration on pointer cancellation and recovery from incomplete inline formulas.
- Construction axes: X/Y/Z have distinct stable references and expected geometry. Revolve equivalent profiles about each axis and check volume; reject missing, foreign-scene and out-of-plane axes without changing geometry/history. Verify axis dependency and related-feature queries, timeline seek/edit, branch replay, and saved public-command replay, including legacy global inputs.
- Editor: pick construction axes through the tree and actual canvas clicks; verify hover, selection and independent/group visibility, profile-filter isolation, document switching and axis restoration on Edit. Symmetric total/half modes show exactly one handle and one canvas input, while Two sides shows two.
- Editor starts with an empty axis and disabled Apply; picking and clearing a visible straight line changes readiness. Show open and dashed construction curves outside axis picking, honor hidden sketches, and avoid duplicate active-sketch geometry. Restore saved line, edge and global axes when editing. Share Extrude's body labels, full tooltips, single-limit replacement, target toggling and clearing, including rejection of the wrong limit type. Check 8 px gaps for To object, Partial and selected targets. Shared angle controls must drag continuously past 180° to 360°, preserve signed and two-sided/symmetric values, and leave Extrude's taper limits unchanged.

- Revolve an ellipse centered at (5,0) with semiaxes 2 and 1 about Y; expect volume 20π². Revolve simple closed fit and control splines, retain their swept faces, and verify positive volume and repeatable recomputation.

# History

Added planar face profiles.

Initial Revolve implementation.
