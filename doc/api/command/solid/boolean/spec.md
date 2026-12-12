# Name

Boolean

# Short Description

Join solids, cut tool bodies out of a main body, or keep only their shared volume. Enable Keep tool bodies to reuse the tools.

# Description

Choose **Solid → Edit → Boolean**. Select the **Main body**, then select one or more **Tool bodies**. Click a tool again to deselect it. If you preselect bodies, the first is the main body. Choose an operation and check the preview before applying.

- **Join** adds the tools to the main body. They must connect through shared faces or overlapping volume, directly or through other tools.
- **Cut** removes material covered by any tool.
- **Intersect** keeps the parts of the main body inside at least one tool. Tools can be separate.

# Scope

One main solid and one or more distinct tool solids in the same modeling scope. Meshes are excluded.

# Intent

Combine existing solids in one editable timeline feature.

# Inputs

Select the main body and tools by body reference. The main body cannot also be a tool.

# Parameters

`core.solid.boolean({ main, tools, mode, keepTools })` accepts `join` (default), `cut` or `intersect`. The default for `keepTools` is false.

# Preview, results and effects

Preview leaves the document unchanged. Apply consumes participating tools unless **Keep tool bodies** is checked. Tools that miss a Cut or Intersect remain unchanged. Editing restores the original inputs at the feature's timeline position.

# Topology and references

The largest piece retains the main body's identity. Other pieces become new bodies. Merge redundant boundaries, validate every result and preserve surviving face references. Faces on kept tools remain independent from the result.

# Errors

Missing or non-solid bodies report NotFound. Foreign or duplicate inputs and empty tool lists report InvalidParameter. Reject disconnected joins, empty results and operations that leave the main solid unchanged. On failure publish no changes and continue replay at the next feature.

# Test cases

- Join adjacent and overlapping blocks, including a chain of tools. Check main identity, merged faces, volumes, tool references and order independence.
- Cut and intersect with separate and overlapping tools. Check fragment counts and volumes, missed tools, preview isolation, retained tools and consumed tools.
- Verify dependencies, downstream references, edit, undo/redo, save/open and repeated replay. Check invalid selections, meshes in either role, misses, no change and empty results preserve committed geometry.
- In the editor verify the illustrated ribbon command, preselection, viewport and navigator selection, active selector, mode previews, keep toggle, Apply, Cancel and timeline editing.

# History

Initial Boolean operation.
