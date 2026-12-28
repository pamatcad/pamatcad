import { editorTheme, ribbonImage } from "./theme";
import rectangularPatternIllustration from "../../../doc/api/command/solid/pattern/illustration-rectangular.svg?raw";
import circularPatternIllustration from "../../../doc/api/command/solid/pattern/illustration-circular.svg?raw";
import linePatternIllustration from "../../../doc/api/command/solid/pattern/illustration-line.svg?raw";
import regionDisplayIllustration from "../../../doc/api/command/mesh/regions/illustration-display.svg?raw";
declare const __PAMATCAD_COMMAND_HELP__: Record<string, { name: string; shortDescription: string }>;
const commandHelp = __PAMATCAD_COMMAND_HELP__;
const illustrations = import.meta.glob<string>("../../../doc/api/command/**/illustration.svg", { query: "?raw", import: "default", eager: true });

/** One tooltip shared by the ribbon, tool window and canvas controls. */
export function initTooltips(roots: HTMLElement[]) {
  const tooltip = document.createElement("div");
  tooltip.id = "ui-tooltip";
  tooltip.className = "ui-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;
  const name = document.createElement("div");
  name.className = "ui-tooltip-name";
  const description = document.createElement("p");
  description.className = "ui-tooltip-description";
  const illustration = document.createElement("img");
  illustration.className = "ui-tooltip-illustration";
  illustration.width = 512;
  illustration.height = 256;
  description.hidden = illustration.hidden = true;
  tooltip.append(name, description, illustration);
  document.body.append(tooltip);
  let active: HTMLElement | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let detailTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let started = 0;
  let expanded = false;
  let warmUntil = 0;
  let pointerPressed = false;
  const artwork = new Map<string, string>();

  const trigger = (target: EventTarget | null) => {
    const element = target instanceof Element ? target.closest<HTMLElement>("[data-tooltip]") : null;
    return element && roots.some(root => root.contains(element)) ? element : undefined;
  };
  const hide = () => {
    clearTimeout(openTimer);
    clearTimeout(detailTimer);
    clearTimeout(closeTimer);
    if (!tooltip.hidden) warmUntil = performance.now() + 500;
    tooltip.hidden = true;
    expanded = false;
    if (active) {
      const describedBy = (active.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(id => id && id !== tooltip.id);
      if (describedBy.length) active.setAttribute("aria-describedby", describedBy.join(" "));
      else active.removeAttribute("aria-describedby");
    }
    active = undefined;
  };
  const valid = () => active?.isConnected && roots.some(root => root.contains(active!)) &&
    !active.closest(".sketch-live-dimensions, .sketch-dimension-input") && active.getClientRects().length &&
    getComputedStyle(active).visibility !== "hidden" && !!active.dataset.tooltip;
  const position = () => {
    if (!valid()) { hide(); return; }
    if (tooltip.hidden) return;
    tooltip.classList.add("ribbon-tooltip");
    const command = active!.dataset.tooltipCommand ?? "";
    const patternHelp: Record<string, {name:string; shortDescription:string; image:string}> = {
      rectangular: {name:"Rectangular Pattern", shortDescription:"Repeat bodies in one or two directions using a count and spacing.", image:rectangularPatternIllustration},
      circular: {name:"Circular Pattern", shortDescription:"Repeat bodies around an axis using a count and angle.", image:circularPatternIllustration},
      line: {name:"Line Pattern", shortDescription:"Repeat bodies along connected curves using a count and spacing.", image:linePatternIllustration},
    };
    const pattern = patternHelp[active!.dataset.solidPattern ?? ""];
    const help = pattern || (Object.hasOwn(commandHelp, command) ? commandHelp[command] : undefined);
    const summary = active!.dataset.tooltipDescription ?? help?.shortDescription;
    const image = active!.id === "meshRegionDisplay" ? regionDisplayIllustration :
      pattern?.image || (command && illustrations[`../../../doc/api/command/${command.replaceAll(".", "/")}/illustration.svg`]);
    name.textContent = active!.dataset.tooltipName || help?.name || active!.dataset.tooltip!;
    // Measure both stages with the full ribbon card, including viewport clamping.
    const caption = !expanded && !!(summary || image);
    description.hidden = !summary;
    description.textContent = summary ?? "";
    illustration.hidden = !image;
    if (!illustration.hidden && image) {
      illustration.alt = name.textContent + " illustration";
      const key = image;
      if (!artwork.has(key)) artwork.set(key, ribbonImage(image, "illustration"));
      const src = artwork.get(key)!;
      if (illustration.getAttribute("src") !== src) illustration.src = src;
    }
    tooltip.classList.toggle("ribbon-tooltip-caption", caption);
    tooltip.classList.toggle("ui-tooltip-expanded", expanded && (!description.hidden || !illustration.hidden));
    const rect = active!.getBoundingClientRect();
    // Keep tooltips outside the command grid, including ribbon overflow menus.
    const menu = active!.closest(".ribbon-popup")?.getBoundingClientRect();
    const anchor = menu ?? active!.closest(".ribbon, #tool-panel, .timeline")?.getBoundingClientRect() ?? rect;
    const size = tooltip.getBoundingClientRect();
    const width = document.documentElement.clientWidth, height = document.documentElement.clientHeight;
    const leftInset = description.hidden && illustration.hidden ? 8 : 20;
    if (caption) description.hidden = illustration.hidden = true;
    let x = Math.max(leftInset, Math.min(rect.left + (rect.width - size.width) / 2, width - size.width - 8));
    const below = anchor.bottom + 6;
    let y = below + size.height <= height - 8 ? below : anchor.top - size.height - 6;
    if (menu && menu.left >= size.width + 6 + leftInset) {
      x = menu.left - size.width - 6;
      y = rect.top;
    }
    // Keep the navigator toggle clickable when a tool switch moves it under the card.
    const toggle = active!.closest(".ribbon") && document.getElementById("toggle-browser")?.getBoundingClientRect();
    if (toggle && !menu && y < toggle.bottom && y + size.height > toggle.top &&
        x < toggle.right && x + size.width > toggle.left && toggle.right + size.width + 14 < width) {
      x = toggle.right + 6;
    }
    tooltip.style.left = x + "px";
    tooltip.style.top = Math.max(8, Math.min(y, height - size.height - 8)) + "px";
  };
  const expandLater = () => {
    clearTimeout(detailTimer);
    if (expanded || tooltip.hidden || !active || !tooltip.classList.contains("ribbon-tooltip-caption")) return;
    detailTimer = setTimeout(() => {
      expanded = true;
      position();
    }, Math.max(0, 500 - (performance.now() - started)));
  };
  illustration.addEventListener("load", position);
  editorTheme.onRibbonChange(() => {
    artwork.clear();
    if (active && !tooltip.hidden) position();
  });
  const show = (element: HTMLElement, immediate = false) => {
    clearTimeout(closeTimer);
    if (active === element && !tooltip.hidden) { expandLater(); return; }
    hide();
    active = element;
    // Native modal dialogs occupy the top layer; their tooltip must share it.
    (element.closest("dialog") ?? document.body).append(tooltip);
    started = performance.now();
    const open = () => {
      if (!valid()) { hide(); return; }
      const describedBy = (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      if (!describedBy.includes(tooltip.id)) describedBy.push(tooltip.id);
      element.setAttribute("aria-describedby", describedBy.join(" "));
      tooltip.hidden = false;
      position();
      expandLater();
    };
    if (immediate || performance.now() < warmUntil) open();
    else openTimer = setTimeout(open, 100);
  };
  const leave = () => {
    if (active === document.activeElement && active?.matches(":focus-visible")) return;
    clearTimeout(openTimer);
    clearTimeout(detailTimer);
    clearTimeout(closeTimer);
    // Let the pointer cross the gap into the tooltip without losing it.
    closeTimer = setTimeout(hide, 100);
  };
  for (const root of roots) {
    root.addEventListener("pointerover", event => {
      if (event.pointerType === "touch" || event.buttons) return;
      const element = trigger(event.target);
      if (element && element !== trigger(event.relatedTarget)) show(element);
    }, true);
    root.addEventListener("pointerout", event => {
      if (trigger(event.target) === active && trigger(event.relatedTarget) !== active) leave();
    }, true);
    root.addEventListener("focusin", event => {
      const element = trigger(event.target);
      if (!pointerPressed && element?.matches(":focus-visible")) show(element, true);
    });
    root.addEventListener("focusout", event => {
      if (trigger(event.target) === active && !active?.matches(":hover") && !tooltip.matches(":hover")) hide();
    });
  }
  tooltip.addEventListener("pointerenter", () => { clearTimeout(closeTimer); expandLater(); });
  tooltip.addEventListener("pointerleave", () => {
    if (!active?.matches(":hover")) leave();
  });
  document.addEventListener("pointerdown", () => { pointerPressed = true; hide(); }, true);
  document.addEventListener("pointerup", () => { pointerPressed = false; }, true);
  document.addEventListener("pointercancel", () => { pointerPressed = false; hide(); }, true);
  // Dismiss while typing or using shortcuts without consuming their events.
  document.addEventListener("keydown", hide, true);
  document.addEventListener("scroll", hide, true);
  document.addEventListener("visibilitychange", hide);
  window.addEventListener("resize", hide);
  window.addEventListener("blur", () => { pointerPressed = false; hide(); });
  const observer = new MutationObserver(records => {
    if (active && records.some(record => !tooltip.contains(record.target))) position();
  });
  for (const root of roots) observer.observe(root, {
    subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "class", "style", "data-tooltip", "data-tooltip-command"],
  });
}
