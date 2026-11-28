# Scene browser

Scene browser is a tabbed Navigator card fixed below the floating ribbon at the upper left of the working area, in a reserved column beside the viewport. It fits its content up to the available height, then scrolls internally. Its header contains a caption and a collapse button. The right side is resizeable, with a default and minimum width of 280 px.

## General tab behaviour

Each tab keeps its icon with an always-visible name below it. Tabs, in sequence, are: Components, Construction, Bodies and Sketches. Tabs switch contextually after a corresponding object has been created - e.g. after a new body is created, a "Bodies" tab becomes active.

Each tab displays a tree, since even flat lists (bodies) can have groups. Each item is visibly nested, with an expander and type icon on the left and a show/hide (eye) button on the right. There are no item menu buttons or group counts. Clicking an object highlights it in the viewport, and vice versa.

Tab state, including the state of the tree, is persisted between sessions, but can be reset via Help → Reset UI. Each document's tabs retain independent scroll positions while open, including when the Navigator is collapsed.

## Verification

- Selection, visibility, keyboard navigation, resizing, persisted expansion and Reset UI preserve model geometry.
- With enough bodies and sketches to overflow, switching between their tabs and Construction restores each scroll position. Collapsing and reopening the Navigator preserves it too.
- At the minimum window size, the card stays within the working area, its header and all four tabs stay visible, and its tree scrolls without overlapping the viewport or timeline.
