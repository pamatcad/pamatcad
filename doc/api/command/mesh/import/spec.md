# Name

Import Mesh

# Short Description

Import an STL, OBJ or 3MF file. Center, move or rotate the mesh before placing it in the scene.

# Description

Choose a file and preview it at its original coordinates. Use Center to bring it to the origin. Drag the handles or enter a translation and rotation before applying.

# Scope
Import triangle mesh bodies into the active scene from STL, OBJ or 3MF.

# Intent
Place imported geometry in the model as one editable timeline feature.

# Inputs
Read ASCII or binary STL, OBJ vertices and polygon faces grouped by object, or 3MF Core mesh objects and build items with their component placements. Import geometry and names. Open surfaces are valid.

# Parameters
STL and OBJ coordinates default to millimeters and accept a source unit. 3MF uses its declared unit. Center places the combined bounding-box center at the active origin. Apply rotation and translation to the group.

# Preview, results and effects
Preview the file and adjust placement with the common Move controls. Apply creates one entry, with independently selectable mesh bodies in the Bodies tab. Cancel discards the preview.

Display mesh bodies with a distinct matte finish, flat shading and triangle outlines. Fade outlines as projected triangles become too small to distinguish. Preview and selection use their normal colors and retain the facet detail.

# Topology and references
Store indexed triangles as one binary archive asset. Replay and edit use the embedded asset. Keep the asset while any retained branch references it.

# Errors
Reject malformed geometry, invalid indices, missing components and unsupported required 3MF extensions. Preserve the committed scene on failed import.

# Test cases
Open Import Mesh from Edit → Import → Mesh… and from Create in the Solid and Mesh workbenches. Verify the same file and placement controls, availability and cancellation without switching workbenches.

Hover over Import Mesh in the Mesh ribbon and verify the expanded tooltip shows the command description and illustration.

Import both STL encodings, multi-object OBJ, and transformed 3MF components. Verify units, initial and centered bounds, one entry after positioning, cancellation, separate body icons, timeline editing, replay and save/open without the source. Verify archive cleanup.

Check solid and mesh materials together, triangle visibility on a flat panel, fading with zoom, theme changes and selection.

# History
Initial Mesh workspace.
