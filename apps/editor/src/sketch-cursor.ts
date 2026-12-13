import { editorTheme } from "./theme";

const symbols = import.meta.glob<string>("./icons/cursors/*.svg", { query: "?raw", import: "default", eager: true });

/** Canvas-local pointer feedback, independent of geometry updates and rendering. */
export class SketchCursor {
  private badge = document.createElement("img");
  private pointer?: PointerEvent;
  private drawing = false;
  private symbol?: string;
  private crosshair = "";
  private image(symbol: string) {
    const colors = editorTheme.definition.colors;
    const svg = symbols[`./icons/cursors/${symbol}.svg`]
      .replaceAll('"#fff"', `"${colors.cursorHalo}"`).replaceAll('"#000"', `"${colors.cursorStroke}"`)
      .replaceAll('"#65727b"', `"${colors.cursorConstraint}"`).replaceAll('"#16a34a"', `"${colors.cursorHighlight}"`);
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }

  setTheme() {
    this.crosshair = this.image("crosshair");
    if (this.symbol) this.badge.src = this.image(this.symbol);
    this.update();
  }

  constructor(private canvas: HTMLCanvasElement, private blocked: (event: PointerEvent) => boolean) {
    this.badge.className = "sketch-cursor-symbol";
    this.badge.alt = "";
    this.badge.setAttribute("aria-hidden", "true");
    this.badge.hidden = true;
    canvas.parentElement!.append(this.badge);
    const move = (event: PointerEvent) => { this.pointer = event; this.update(); };
    for (const event of ["pointerenter", "pointermove", "pointerdown", "pointerup"] as const) canvas.addEventListener(event, move, true);
    const leave = () => { this.pointer = undefined; this.update(); };
    canvas.addEventListener("pointerleave", leave);
    canvas.addEventListener("pointercancel", leave);
    window.addEventListener("blur", leave);
  }

  set(symbol?: string, drawing = false) {
    if (symbol !== this.symbol) {
      this.symbol = symbol;
      if (symbol) this.badge.src = this.image(symbol);
      else this.badge.removeAttribute("src");
    }
    this.drawing = drawing;
    this.update();
  }

  private update() {
    const event = this.pointer;
    const visible = !!event && event.pointerType !== "touch" && !(event.buttons & ~1) && !this.blocked(event) && !!this.symbol;
    this.badge.hidden = !visible;
    this.canvas.style.cursor = visible && this.drawing ? `url("${this.crosshair}") 8 8, crosshair` : "default";
    if (visible) {
      this.badge.style.left = `${event.clientX + 12}px`;
      this.badge.style.top = `${event.clientY + 12}px`;
    }
  }
}
