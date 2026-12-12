// PamatCAD post v1 · Generic GRBL 1.1
function post(program) {
  const { machine, workOffset, paths } = program
  const files = []
  const number = n => String(+n.toFixed(5))
  let lines
  function finish() {
    if (!lines) return
    lines.push("M30")
    files.push({ name: String(files.length + 1).padStart(3, "0") + "-grbl.nc", content: lines.join("\n") + "\n" })
  }
  for (const path of paths) {
    if (!path.moves.length) continue
    const changed = path.toolChange
    if (changed && machine.split) { finish(); lines = null }
    if (!lines) lines = ["G21 G17 G90 G94 G40 G49", "G" + workOffset]
    else if (changed) {
      lines.push("M0 (Change tool and verify work zero)")
    }
    lines.push("(Tool diameter " + number(path.diameter) + " mm)")
    if (!path.spindle.manual) {
      lines.push("M3 S" + Math.round(path.spindle.rpm))
      if (path.spindle.dwell > 0) lines.push("G4 P" + number(path.spindle.dwell))
    } else lines.push("(Manual spindle " + Math.round(path.preset.rpm) + " RPM)")
    path.moves.forEach(({to,feed}, i) => {
      const [x,y,z] = to.map(number)
      if (!i) lines.push("G0 Z" + z)
      lines.push((feed ? "G1" : "G0") + " X" + x + " Y" + y + " Z" + z + (feed ? " F" + number(feed) : ""))
    })
    if (path.spindle.stopAfter && !path.spindle.manual) lines.push("M5")
  }
  finish()
  return files
}
