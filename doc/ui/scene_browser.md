# Scene browser

Scene browser is a tabbed Navigator card fixed below the floating ribbon at the upper left of the working area, overlaid on the full-width viewport. It fits its content up to the available height, then scrolls internally. Its header contains a caption and a collapse button. The right side is resizeable, with a default and minimum width of 280 px.

## General tab behaviour

Each tab keeps its icon with an always-visible name below it. Tabs, in sequence, are: Parts, Construction, Bodies and Sketches. Tabs switch contextually after a corresponding object has been created - e.g. after a new body is created, a "Bodies" tab becomes active.

Each tab displays a tree, since even flat lists (bodies) can have groups. Each item is visibly nested, with an expander and type icon on the left and a show/hide (eye) button on the right. There are no item menu buttons or group counts. Clicking an object highlights it in the viewport, and vice versa.

Tab state, including the state of the tree, is persisted between sessions, but can be reset via Help → Reset UI. Each document's tabs retain independent scroll positions while open, including when the Navigator is collapsed.

Construction → Origin contains the three planes and the X/Y/Z axes. Axes are named scene objects with stable references, individual show/hide controls, and matching tree/viewport selection and hover. The initial axes retain their XYZ colors and start visible. Additional axes use the same scene collection and selection path. The view-cube triad remains a navigation control.

Right-clicking a geometry row opens Find in viewport and Highlight in timeline. Find reveals hidden geometry and frames it without changing view direction; a region reveals its sketch. Timeline highlighting shows all features that created or affected a body, or the owning feature for other geometry, and scrolls to the first match. Origin planes and axes have no owning feature.

## Parts

The Parts tab shows each occurrence and its geometry. Double-click an occurrence to activate its definition. New modeling operations use that Part’s local coordinates and bodies. Double-click the active Part to return to its parent. The active geometry is highlighted and other geometry is dimmed. A pin marks grounded Parts. Owned objects appear in their Part, and root-owned objects appear in the Bodies, Sketches and Construction tabs.

Right-click a body, sketch or custom construction object to move it to a Part or remove it from its Part. The transfer preserves its position in the chosen occurrence and takes effect at that timeline entry. **Find in timeline** on a Part includes its nested Parts. **Show full timeline** clears the filter.

## Verification

- With origin geometry and user-created planes and axes hidden, start a sketch and a construction plane: only origin geometry is temporarily revealed, and closing each tool restores its visibility.

- Context actions reveal and frame hidden objects, highlight their timeline features, and disable timeline highlighting for origin geometry.

- Select each origin axis in the tree and viewport, hide/show it individually and through Origin, and verify it is accepted by Revolve's Axis picker. Editing/replay and document switching preserve the axis reference and eye state.
- Selection, visibility, keyboard navigation, resizing, persisted expansion and Reset UI preserve model geometry.
- With enough bodies and sketches to overflow, switching between their tabs and Construction restores each scroll position. Collapsing and reopening the Navigator preserves it too.
- At the minimum window size, the card stays within the working area, its header and all four tabs stay visible, and its tree scrolls within the card without overlapping the timeline.
- Exposed canvas below the Navigator supports sketch drawing and selection. Collapsing or resizing the Navigator keeps the canvas bounds unchanged.
