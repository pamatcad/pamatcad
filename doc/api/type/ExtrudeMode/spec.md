# Name

Extrusion result

# Short Description

Choose what happens to the extruded material.

# Description

For a cut or join, select target bodies to limit which solids can change.

# Variants

## `newBody` — New body

Create a separate solid. Disconnected profiles can create several solids.

## `cut` — Cut

Remove the extruded volume from the target bodies. A body disappears if the cut removes all of its material.

## `join` — Join

Add the extruded volume to the bodies it meets. A join can merge several bodies into one.

## `intersect` — Intersect

Keep only the target material inside the swept volume. Select this mode explicitly.

## `auto` — Auto

Choose New body when the swept volume is separate, Join when it touches without penetrating, and Cut when it penetrates an existing target body. Preview displays the resolved mode.
