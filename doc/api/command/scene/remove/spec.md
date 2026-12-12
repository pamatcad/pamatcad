# Name

Remove

# Short Description

Remove selected objects at the current timeline position.

# Description

In the navigator, Shift-click to select objects, then right-click a selected row and choose Remove. Roll back before an entry to restore its object. Use Remove from Part instead to keep a member in the scene and change its parent.

# Scope
Scene objects and Part occurrences.

# Intent
End an object's presence in the model while preserving earlier operations.

# Inputs
Accept solid and mesh bodies, completed sketches, custom planes, axes, points and Part occurrences. The built-in origin geometry is permanent.

# Parameters
`scene.remove(targets)` takes a nonempty array of distinct targets. Use `{type, id}` for body, sketch or construction and `{type: "part", occurrence}` for a full Part path.

# Preview, results and effects
Apply immediately as one undoable action. Each target gets a separate timeline entry. Process members before their Parts and nested occurrences before ancestors.

Removing an occurrence preserves the other occurrences. The last occurrence takes its contents with it, including construction and any nested Parts with no surviving occurrences. Removing a member affects every occurrence of its Part.

# Topology and references
Keep the source features and embedded import assets. Evaluate membership at the removal position on replay. Earlier results stay intact. Later features that need a missing input can fail and replay continues.

# Errors
Reject invalid or duplicate targets, built-ins and unfinished sketches without applying any part of the selection. Report missing targets on replay.

# Test cases
- Remove a mixed selection across tabs. Check distinct entries, intermediate rollback, undo, redo, replay and save/open. Reject missing, duplicate and origin targets atomically.
- Remove imported solid and mesh bodies. Compare embedded bytes, reopen with and without cached geometry, roll back and delete a removal entry.
- Remove a Part and its body together on a branch. Check both rollback positions and verify the main branch is unchanged.
- Remove shared members, individual and final occurrences, and a nested occurrence under linked parents. Verify surviving objects and restored construction. Transfer from the sole surviving copy at its placement and reject removed paths.
- Remove custom axes and points, edit a historical sketch and advance through its removal. Insert a removal before an extrusion and verify an independent body still builds.

# History
Initial navigator and SDK command.
