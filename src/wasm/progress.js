addToLibrary({
  pamatcad_open_progress__deps: ["$UTF8ToString"],
  pamatcad_open_progress(command, len, current, total) {
    Module["onOpenProgress"]?.(len ? UTF8ToString(command, len) : null, current, total);
  },
});
