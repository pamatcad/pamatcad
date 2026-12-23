# Name

Revolve

# Short Description

Rotate one or more curves or face boundaries around a straight axis.

# Description

Select sketch curves, edges, regions or faces, then choose a straight axis. Use Full circle, Partial or To object. Drag the angle handles to adjust a partial turn.

# Scope

Surface workspace.

# Intent

Rotate one or more curves or face boundaries around a straight axis.

# Inputs

Select nonbranching chains in any order. A region or face contributes all boundary loops, including holes. Periodic seams are excluded. Pick a global or construction axis, a sketch line or a straight edge, including the straight side of a tapered surface.

# Parameters

Combine `profile.curves`, `regions` and `faces`. Supply `axis` and `parameters.extent` using [Revolve settings](../../solid/revolve/spec.md) without a Boolean mode. Partial supports signed formulas, One side, Two sides and Symmetric with total or half angle. To object uses the earliest contact of any section with a bounded face or body in the chosen direction. Legacy `angle` remains a one-sided turn.

# Preview, results and effects

Preview and Apply share one sweep angle for all chains. Apply records one editable operation and preserves the source and limiting objects. A full turn with free rims remains a sheet.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Compare 270° and 360° semicircle revolutions. Verify a torus, sphere and open cylinder. Edit the angle and replay. Check mixed disconnected lines, regions and face boundaries with holes, signed and two-sided sweeps, symmetric half and total angles, shared first contact, reverse, handles and formula edits. Change the taper of an edge axis and replay after reopening. Reject curved axes, invalid angles and unreachable limits. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Shared Solid Revolve extent controls and added boundary selection and persistent sheet axes.
