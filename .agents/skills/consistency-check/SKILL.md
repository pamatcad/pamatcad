---
name: consistency-check
description: Check if implementations are consistent
---

The goal of this skill is to avoid code duplication or custom implementation where a shared one is available.

Check list

- Core / API
  - commands share the same formula calculation
  - commands parameters follow the same convention (angle1, angle2, etc)
- UI
  - no custom dialogs or styles are used unless explicitly defined
  - value inputs (length, angle) are consistent throughout all commands, including style, formula parsing, and autocomplete
  - checkboxes and radio buttons use the same style throughout the app
  - paddings around and between sections are consistent
  - controls are aligned accordingly (e.g. numeric controls adn their labels are aligned in the same way, have similar classes and styles)
  - tool sections have similar design and behaviour
  - dialog and menu styles (rounding, shadows, fonts) are consistent
  - selectors should be consistent - e.g. sketch selectors, body selectors, reference selectors etc;
  - handles (dragging or rotation) are shared between commands
- General
  - check for duplicate code and re-implementations of the same thing
  - check for clearly unused code or tests checking for absent features