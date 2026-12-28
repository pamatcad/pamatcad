# Name

Sweep

# Short Description

Carry a section along a path to form a sheet.

# Description

Select a section and a connected path. For constant or scaled sections, Shift-click to add independent profiles. Choose how the section turns at bends. Drag the rotation ring to turn the section or drag intermediate sections along the path. End size 50% halves the section dimensions.

# Scope

Surface workspace.

# Intent

Carry a section along a path to form a sheet.

# Inputs

Constant and scaled sweeps accept disconnected curve chains, regions and planar faces. Changing sections require one connected chain, region or face at each station. Sweep outer and hole boundaries separately. Section stations must match in closure and number of boundaries. Use a connected path and optional guide.

# Parameters

Pass `profile`, `path` and `parameters`. Put all curve chains in `profile.curves` and any further regions and faces in `additionalProfiles`. Use [Sweep orientation, placement, section and transition](../../solid/sweep/spec.md#parameters), including their defaults and compatibility rules. Use `reverse` on curve chains to reverse traversal. Use the sketch plane for planar sketch sections. For a straight model edge without a unique plane use the path tangent as the rotation axis. No Boolean mode or targets apply. Leave the ends open and reject unresolved self-intersections.

Older curve sweeps without `parameters` keep their original placement, optional `guide`, `fixed` and positive scale factor (default 1). Do not combine these fields with `parameters`.

# Preview, results and effects

With `preview: true`, `draft: true` returns provisional sheets for display. Request a regular preview for validation and solid closure. Only a validated preview can be reused on Apply. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Self-intersections can include `sweepFaces`, pairs of zero-based draft body indices and face IDs. Invalid input or geometry preserves committed bodies and history.

# Test cases

- Sweep disconnected lines, a region and a face together. Check constant and scaled previews, separate outputs, one timeline entry, editing and replay. Reject a batch at a changing section.

Sweep a 15 mm circle around a 40 mm radius quarter bend and along a closed circle. Check open ends on the elbow and solid closure on the ring. Reject disconnected paths. Run the applicable [connected workflows](../../../surface.md#acceptance).

- Check open chains, region and face boundaries with holes, all seven frames, guide options, reverse, ring rotation, 50/100/200% end sizes, uneven path lengths and all three corner transitions.
- Drag an intermediate section, keep the last at 100%, check taper and rotation formulas, parameter rename, edits, Cancel and replay. Reject invalid stations, mismatched profiles and incompatible settings without history changes.
- Check draft and fault highlighting on a tight spline, legacy replay, closed-path conversion and unchanged Solid Sweep behavior.

# History

Added multiple starting profiles for constant and scaled sweeps.

Added shared Sweep placement, guide and corner controls, percentage taper, multiple sections and viewport handles. Previous curve-only sweeps retain their original placement.
