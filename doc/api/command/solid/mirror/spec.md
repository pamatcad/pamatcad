# Name

Mirror

# Short Description

Reflect bodies, Part instances or supported feature geometry across a plane.

# Description

Select bodies, Part instances or pattern-supported timeline features, then choose a construction plane or planar face. Mirrored instances share their original Part definition.

# Scope

An editable reflection of the selected objects or the evaluated tools of earlier features.

# Intent

Reflect bodies, Part instances or supported feature geometry across a plane.

# Inputs

Choose sources and an origin plane, construction plane or planar face. Feature eligibility follows solid patterns.

# Parameters

Store the source references and mirror-plane reference. For a face selection, resolve the plane from the face when previewing, applying and replaying.

# Preview, results and effects

Keep the source. Reflect the complete shape for bodies, preserve the definition link for instances and repeat the original Boolean operation for features.

# Topology and references

Preserve surviving body identities and references through timeline edits.

# Errors

Reject missing or nonplanar supports and ineligible feature sources.

# Test cases

Mirror an offset block and verify handedness, volume and placement. Mirror a cut and verify the target loses material. Move the plane, replay and reopen.

# History

2026-12-10: Initial design.
