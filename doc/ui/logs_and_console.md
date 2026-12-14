# Console execution

While a script runs, Run becomes Stop. Stop terminates the JavaScript worker, waits for already dispatched CAD commands, then refreshes the scene and restores editing. Completed model edits remain. Scripts have no automatic time limit. This behavior also applies to the detached console.

## Main window size

In the desktop console, enter `window.resize(1280, 840)` or `window.resize("FHD")`. In a script, use `const { width, height } = await window.resize("1080p")` to get the actual inner size in logical pixels. The window manager may limit the result. Numeric dimensions must be whole numbers of at least 800 × 600.

| Preset | Alias | Width × height |
| --- | --- | --- |
| 4320p | 8K | 7680 × 4320 |
| 2160p | 4K | 3840 × 2160 |
| 1440p | 2K | 2560 × 1440 |
| 1080p | FHD | 1920 × 1080 |
| 720p | HD | 1280 × 720 |

### Test cases

- Docked and detached consoles resize the main editor only. The model, timeline and undo history stay unchanged.
- Presets and aliases are case-insensitive. Unknown presets, invalid dimensions and browser requests report an error without resizing.

# Command log timing

Each command shows elapsed milliseconds on the right, with one decimal place. Timing runs from dispatch through response or failure, including queueing and communication; it excludes input debounce and viewport rendering. Pending commands show `…`.

## Test cases

- Successful and failed commands receive timings in their own rows. A held command stays pending while another request completes; its elapsed time includes the hold.
- Times align to the right in docked and detached output, and survive docking with the command history.

# Log

The output dock has separate Console, Command log, Log, and Scene browser tabs. Log reports timeline edits and recomputation from the core: branch, changed inputs, evaluation/reuse reasons, failures and blocked dependents, and completion totals. Failed runs remain visible even though their proposed geometry is not committed. Preview requests do not flood the recomputation log.

Each document retains at most 10,000 single-line records; oldest records are evicted first. The limit is fixed for now. Records survive document switching and output-panel detachment. Sequence-based reads avoid duplicates and identify gaps after eviction. The rendered history is bounded by the same limit. Logging must not change evaluation outcomes.

## Test cases

- Successful, unchanged, failed and multi-branch recalculations report accurate causes and evaluated/reused totals; command timings remain separate.
- More than 10,000 records retain exactly the latest 10,000 in order; incremental reads neither duplicate records nor silently conceal eviction.
- Docked/detached Log and Command log retain independent histories across document switches, including failed commands and inactive-branch recalculation.
