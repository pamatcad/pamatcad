import formulaIcon from "./icons/formula.svg?raw";
import parametersIcon from "./icons/parameters.svg?raw";
import { bindRibbonPaints, editorTheme, ribbonImage } from "./theme";
import { registerRibbonShortcuts } from "./shortcuts";
import surfaceIcon from "./icons/surface-body.svg?url";
import solidIcon from "./icons/scene.svg?url";
import sketchIcon from "./icons/sketch.svg?url";
import type { ConstraintKind } from "@pamatcad/sdk";
import type { SketchTool } from "./tools/sketch";
import { variants, type SketchToolName } from "./tools/sketch-geometry";

import meshIcon from "./icons/mesh-body.svg?url";
import camIcon from "./icons/cam.svg?url";
import supportIcon from "./icons/support-3d.svg?url";
import sheetIcon from "./icons/sheet-metal.svg?url";
const workbenches = { solid: solidIcon, surface:surfaceIcon, sketch: sketchIcon, sheetMetal:sheetIcon, mesh:meshIcon, "3d":supportIcon, cam:camIcon };
// Keep image-based commands isolated (pattern icons reuse local SVG IDs).
const images = import.meta.glob<string>("./icons/{assembly-*,origin,components,sheet-*,support-3d,cam*,orthographic,perspective,part-*,solid-*,measure,mesh-import,mesh-body,surface-body,eye,sketch,scene}.svg",
  { query: "?raw", import: "default", eager: true });
const urls = import.meta.glob<string>("./icons/{assembly-*,origin,components,sheet-*,support-3d,cam*,orthographic,perspective,part-*,solid-*,measure,mesh-import,mesh-body,surface-body,eye,sketch,scene}.svg",
  { query: "?url", import: "default", eager: true });
export type Workbench = keyof typeof workbenches;
const icons = import.meta.glob<string>("./icons/sketch-*.svg", { query: "?raw", import: "default", eager: true });
const geometry: SketchToolName[] = ["point", "line", "rectangle", "circle", "arc", "ellipse", "slot", "spline", "text"];
const constraints: ConstraintKind[] = ["equal", "coincident", "fix", "concentric", "midpoint", "parallel", "perpendicular", "tangent", "horizontal", "vertical", "symmetric", "collinear", "pointOnCurve"];
const editing: (SketchToolName | "intersectSketch")[] = ["dimension", "project", "fitGeometry", "intersectSketch", "offset", "split", "rounding", "scale", "move", "remove", "gridPattern", "circularPattern", "alongLinePattern"];
const title = (name: string) => name === "sheetMetal" ? "Sheet Metal" : name === "3d" ? "3D" : name === "cam" ? "CAM" : (name === "rounding" ? "fillet" : name).replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase());

export function initRibbon(root: HTMLElement, changeWorkbench: (value: Workbench) => void,
  currentSketch: () => SketchTool | undefined, runShortcut: (command: HTMLButtonElement) => void) {
  const selector = root.querySelector<HTMLButtonElement>("#workbench")!;
  const workbenchIcon = root.querySelector<HTMLImageElement>("#workbench-icon")!;
  const workbenchName = root.querySelector<HTMLElement>("#workbench-name")!;
  const workbenchMenu = root.querySelector<HTMLElement>("#workbench-menu")!;
  const workbenchButtons: HTMLButtonElement[] = [];
  const columns = Math.max(2, Math.ceil(Math.sqrt(Object.keys(workbenches).length)));
  workbenchMenu.style.setProperty("--workbench-columns", String(columns));
  const solid = root.querySelector<HTMLElement>("#solid-ribbon")!;
  const sketch = root.querySelector<HTMLElement>("#sketch-ribbon")!;
  const toolsRibbon = root.querySelector<HTMLElement>("#tools-ribbon")!;
  const buttons: HTMLButtonElement[] = [];
  const more = root.querySelector<HTMLButtonElement>("#ribbon-more")!;
  const popup = root.querySelector<HTMLElement>("#ribbon-overflow-menu")!;
  const viewport = document.querySelector<HTMLElement>("#viewport")!;
  const viewControls = viewport.querySelector<HTMLElement>(".view-top")!;
  const gizmoBounds = () => {
    const view = viewport.getBoundingClientRect();
    const controls = viewControls.getBoundingClientRect();
    const size = parseFloat(getComputedStyle(viewport).getPropertyValue("--gizmo-size")) || 120;
    return { left: Math.min(view.right - size, controls.left), bottom: Math.max(view.top + size, controls.bottom) };
  };
  const positionMenu = (menu: HTMLElement, anchor?: HTMLElement) => {
    const gizmo = gizmoBounds();
    const besideGizmo = gizmo.left - 32 - menu.offsetWidth;
    const rightLimit = Math.min(innerWidth - menu.offsetWidth - 8, besideGizmo >= 8 ? besideGizmo : Infinity);
    const preferred = anchor ? anchor.getBoundingClientRect().left : (innerWidth - menu.offsetWidth) / 2;
    const left = Math.max(8, Math.min(preferred, rightLimit));
    let top = root.getBoundingClientRect().bottom + 6;
    if (besideGizmo < 8) top = Math.max(top, gizmo.bottom + 32);
    menu.style.left = left + "px";
    menu.style.top = top + "px";
    menu.style.maxHeight = Math.max(0, innerHeight - top - 8) + "px";
  };
  for (const [command, svg] of [
    ["#parameters", parametersIcon],
    ['[data-part-command="create"]', images["./icons/part-create.svg"]],
    ['[data-part-command="ground"]', images["./icons/part-ground.svg"]],
  ]) {
    root.querySelector(command + " img")!.outerHTML = svg;
    root.querySelector(command + " svg")!.setAttribute("aria-hidden", "true");
  }
  const closeWorkbenchMenu = (restoreFocus = false) => {
    if (workbenchMenu.hidden) return;
    workbenchMenu.hidden = true;
    selector.setAttribute("aria-expanded", "false");
    if (restoreFocus && !selector.disabled) selector.focus();
  };
  const openWorkbenchMenu = () => {
    if (selector.disabled) return;
    closeOverflow();
    workbenchMenu.hidden = false;
    selector.setAttribute("aria-expanded", "true");
    positionMenu(workbenchMenu, selector);
    (workbenchButtons.find(button => button.value === selector.value) ?? workbenchButtons[0])?.focus();
  };
  for (const [name, icon] of Object.entries(workbenches)) {
    const button = document.createElement("button");
    button.type = "button";
    button.value = name;
    button.setAttribute("role", "menuitemradio");
    if (name === "sheetMetal") {
      button.dataset.tooltip = title(name);
      button.dataset.tooltipCommand = "sheetMetal";
      button.dataset.tooltipDescription = "Create folded parts from sheet stock and develop flat patterns for cutting.";
    }
    button.tabIndex = -1;
    const image = document.createElement("img");
    image.src = icon;
    image.alt = "";
    const label = document.createElement("span");
    label.textContent = title(name);
    button.append(image, label);
    button.onclick = () => {
      closeWorkbenchMenu(true);
      changeWorkbench(name as Workbench);
    };
    button.onfocus = () => {
      for (const item of workbenchButtons) item.tabIndex = item === button ? 0 : -1;
    };
    workbenchButtons.push(button);
    workbenchMenu.append(button);
  }
  selector.onclick = () => workbenchMenu.hidden ? openWorkbenchMenu() : closeWorkbenchMenu(true);
  selector.onkeydown = event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    event.stopPropagation();
    openWorkbenchMenu();
  };
  workbenchMenu.onkeydown = event => {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      closeWorkbenchMenu(true);
      return;
    }
    const index = workbenchButtons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    let next = index;
    switch (event.key) {
      case "ArrowLeft": if (index % columns > 0) next--; break;
      case "ArrowRight": if ((index + 1) % columns > 0 && index + 1 < workbenchButtons.length) next++; break;
      case "ArrowUp": if (index >= columns) next -= columns; break;
      case "ArrowDown": if (index + columns < workbenchButtons.length) next += columns; break;
      case "Home": next = 0; break;
      case "End": next = workbenchButtons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    workbenchButtons[next].focus();
  };
  for (const event of ["pointerdown", "focusin"] as const) document.addEventListener(event, event => {
    if (event.target instanceof Node && !workbenchMenu.contains(event.target) && !selector.contains(event.target)) closeWorkbenchMenu();
    if (event.target instanceof Node && !popup.contains(event.target) && !popupTrigger?.contains(event.target)) closeOverflow();
  });
  window.addEventListener("blur", () => { closeWorkbenchMenu(); closeOverflow(); });

  for (const [label, names] of [["Geometry", geometry], ["Constraints", constraints], ["Tools", editing]] as const) {
    const group = document.createElement("div");
    group.className = "tool-group";
    const tools = document.createElement("div");
    tools.className = "tools ribbon-icon-tools sketch-ribbon-tools";
    tools.setAttribute("role", "toolbar");
    tools.setAttribute("aria-label", label);
    for (const name of names) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.tooltip = title(name);
      if (name === "fitGeometry") button.dataset.tooltipCommand = "sketch.fitGeometry";
      button.setAttribute("aria-label", button.dataset.tooltip);
      const iconName = label === "Constraints" ? "constraint-" + name.replace(/[A-Z]/g, c => "-" + c.toLowerCase()) : name.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
      button.innerHTML = icons[`./icons/sketch-${iconName}.svg`];
      button.querySelector("svg")!.setAttribute("aria-hidden", "true");
      const commandLabel = document.createElement("span");
      commandLabel.className = "ribbon-command-label";
      commandLabel.textContent = button.dataset.tooltip;
      button.append(commandLabel);
      if (name === "intersectSketch") {
        button.id = name;
        button.dataset.tooltipCommand = "sketch.intersect";
        button.disabled = true;
        tools.append(button);
        continue;
      }
      if (label === "Constraints") {
        button.dataset.constraint = name;
        button.onclick = () => { currentSketch()?.chooseConstraint(name as ConstraintKind); };
      } else {
        button.dataset.tool = name;
        button.onclick = () => {
          const tool = currentSketch();
          tool?.choose(tool.tool === name ? "select" : name as SketchToolName);
        };
      }
      tools.append(button);
      buttons.push(button);
    }
    const caption = document.createElement("span");
    caption.textContent = label;
    group.append(tools, caption);
    sketch.append(group);
  }

  const newSketch = solid.querySelector<HTMLButtonElement>("#new-sketch")!;
  const sketchLinks = ["mesh", "sketch", "sheetMetal"].map(workbench => {
    const command = newSketch.cloneNode(true) as HTMLButtonElement;
    command.id = workbench + "-new-sketch";
    command.onclick = () => newSketch.click();
    root.querySelector("#" + workbench + "-ribbon .tools")!.prepend(command);
    return command;
  });
  bindRibbonPaints(root);
  const imageSources = new Map(Object.entries(urls).map(([file, url]) => [new URL(url, document.baseURI).href, file]));
  // In dev, HTML <img> tags use source paths even when ?url imports are inlined.
  if (import.meta.env.DEV) for (const file of Object.keys(images)) {
    imageSources.set(new URL(file, import.meta.url).href, file);
  }
  const imageElements = [...root.querySelectorAll<HTMLImageElement>("img"),
    ...document.querySelectorAll<HTMLImageElement>("#camera-mode img, #camera-modes img")];
  const paintImage = (image: HTMLImageElement) => {
    const file = imageSources.get(image.src);
    if (!file) return;
    const kind = file.endsWith("cam-machine.svg") ? "machine" : image.closest("#camera-mode, #camera-modes") ? "camera"
      : file.includes("mesh-") ? "mesh" : "icon";
    const src = ribbonImage(images[file], kind);
    if (image.srcset !== src) image.srcset = src;
  };
  editorTheme.onRibbonChange(colors => {
    const formula = formulaIcon.replace("#798fa5", colors.formulaSymbol);
    document.documentElement.style.setProperty("--formula-icon", `url("data:image/svg+xml,${encodeURIComponent(formula)}")`);
    imageElements.forEach(paintImage);
    // Tool headers clone ribbon images after the ribbon is initialized.
    document.querySelectorAll<HTMLImageElement>("#tool-panel .tool-window-header h2 img, .cam-body img").forEach(paintImage);
  });

  const sections = Array.from(root.querySelectorAll<HTMLElement>(".tool-group"), element => {
    const tools = element.querySelector<HTMLElement>(".tools")!;
    const commands = Array.from(tools.querySelectorAll<HTMLButtonElement>("button"));
    const oldCaption = element.querySelector<HTMLElement>(":scope > span")!;
    const caption = document.createElement("button");
    caption.type = "button";
    caption.className = "section-caption";
    caption.textContent = oldCaption.textContent;
    caption.setAttribute("aria-haspopup", "dialog");
    caption.setAttribute("aria-controls", popup.id);
    caption.setAttribute("aria-expanded", "false");
    oldCaption.replaceWith(caption);
    return { element, host: element.parentElement!, tools, commands, caption,
      columns: tools.classList.contains("ribbon-icon-tools") ? Math.ceil(commands.length / 2) : 0,
      visibleCount: commands.length };
  });
  registerRibbonShortcuts(sections);
  const modelingSections = ["solid", "sheetMetal", "surface", "mesh", "support", "construction", "configuration", "tools"]
    .flatMap(name => sections.filter(section => section.host.id === name + "-ribbon"));
  let searchSections = sections;
  const search = root.querySelector<HTMLElement>("#ribbon-search")!;
  const input = search.querySelector("input")!;
  const results = search.querySelector<HTMLElement>("#ribbon-results")!;
  const empty = search.querySelector<HTMLElement>("[role=status]")!;
  const matches: { command: HTMLButtonElement; variant?: number }[] = [];
  let selected = 0;
  let previousFocus: HTMLElement | null = null;
  let pointer: { x: number; y: number } | undefined;
  let searchOrigin: typeof pointer;
  for (const type of ["pointermove", "pointerdown"] as const) {
    document.addEventListener(type, event => {
      pointer = { x: event.clientX, y: event.clientY };
      // The first move can land outside before the new popup receives pointerenter.
      if (!search.hidden && !search.contains(event.target as Node)) closeSearch();
    }, true);
  }
  const positionSearch = () => {
    if (!searchOrigin) return positionMenu(search);
    search.style.left = Math.max(0, Math.min(searchOrigin.x - 10, innerWidth - search.offsetWidth)) + "px";
    search.style.top = Math.max(0, Math.min(searchOrigin.y - 10, innerHeight - search.offsetHeight)) + "px";
  };
  const selectMatch = (index: number, scroll = true) => {
    results.children[selected]?.setAttribute("aria-selected", "false");
    selected = index;
    const row = results.children[index];
    if (!row) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    row.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", row.id);
    if (scroll) row.scrollIntoView({ block: "nearest" });
  };
  const updateSearch = () => {
    const prefix = input.value.trim().toLowerCase();
    results.replaceChildren();
    matches.length = 0;
    const seen = new Set<string>();
    const candidates = [];
    for (const section of prefix ? searchSections : []) {
      for (const command of section.commands) {
        const label = command.dataset.tooltip ?? command.textContent.trim();
        if (command.disabled || !label.toLowerCase().startsWith(prefix)) continue;
        if (section.host.hidden && command.hasAttribute("data-search-local")) continue;
        // New sketch and Import Mesh each have several ribbon entries.
        const action = command.dataset.tooltipCommand;
        if (action === "sketch.create" || action === "mesh.import") {
          if (seen.has(action)) continue;
          seen.add(action);
        }
        candidates.push({ command, label, host: section.host });
      }
    }
    for (const { command, label, host } of candidates) {
      const duplicate = candidates.some(other => other.command !== command && other.label === label);
      const workspace = host.id === "support-ribbon" ? "3d" : host.id.replace(/-ribbon$/, "");
      const tool = command.dataset.tool as SketchToolName | undefined;
      const names = tool && variants[tool].length > 1 ? variants[tool] : [undefined];
      names.forEach((name, index) => {
        const row = document.createElement("div");
        const rowIndex = matches.length;
        row.id = "ribbon-result-" + rowIndex;
        row.setAttribute("role", "option");
        const variantIcon = name && icons[`./icons/sketch-${tool}-${index}.svg`];
        if (variantIcon) {
          row.innerHTML = variantIcon;
          bindRibbonPaints(row);
        } else {
          row.append(command.querySelector("img, svg")!.cloneNode(true));
        }
        const icon = row.firstElementChild!;
        icon.querySelector("title")?.remove();
        icon.querySelectorAll("[id]").forEach(element => element.removeAttribute("id"));
        icon.removeAttribute("aria-labelledby");
        icon.setAttribute("aria-hidden", "true");
        const suffix = name ?? (duplicate ? title(workspace) : "");
        row.append(suffix ? label + " — " + suffix : label);
        row.onpointermove = () => { if (selected !== rowIndex) selectMatch(rowIndex, false); };
        row.onpointerdown = event => event.preventDefault(); // Keep focus in the search field until click.
        row.onclick = () => runMatch(rowIndex);
        results.append(row);
        matches.push({ command, variant: name ? index : undefined });
      });
    }
    results.hidden = !matches.length;
    empty.hidden = !prefix || !!matches.length;
    input.setAttribute("aria-expanded", String(!results.hidden));
    positionSearch();
    selectMatch(0);
  };
  const closeSearch = () => {
    if (search.hidden) return;
    search.hidden = true;
    input.setAttribute("aria-expanded", "false");
    if (document.activeElement === input) {
      input.blur();
      previousFocus?.focus({ preventScroll: true });
    }
    previousFocus = null;
  };
  const runMatch = (index: number) => {
    const { command, variant } = matches[index];
    closeSearch();
    if (command.disabled) return;
    if (variant !== undefined) currentSketch()?.choose(command.dataset.tool as SketchToolName, variant);
    else runShortcut(command);
  };
  search.onpointerleave = closeSearch;
  input.onblur = closeSearch;
  window.addEventListener("blur", closeSearch);
  input.oninput = updateSearch;
  input.onkeydown = event => {
    event.stopPropagation();
    if (event.isComposing || !["Escape", "Enter", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Escape") return closeSearch();
    if (!matches.length) return;
    if (event.key !== "Enter") {
      selectMatch((selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
      return;
    }
    runMatch(selected);
  };

  let popupTrigger: HTMLButtonElement | undefined;
  const closeOverflow = (restoreFocus = false) => {
    if (popup.hidden) return;
    const trigger = popupTrigger;
    popup.hidden = true;
    popupTrigger = undefined;
    trigger?.setAttribute("aria-expanded", "false");
    // Move the original commands back, retaining their callbacks and live state.
    for (const section of sections) {
      section.commands.forEach((command, index) => {
        if (command.parentElement !== section.tools) section.tools.append(command);
        command.hidden = index >= section.visibleCount;
      });
    }
    popup.replaceChildren();
    if (restoreFocus && trigger && !trigger.disabled) trigger.focus();
  };
  const openOverflow = (trigger: HTMLButtonElement) => {
    if (trigger.disabled) return;
    const wasOpen = popupTrigger === trigger;
    closeOverflow();
    closeWorkbenchMenu();
    if (wasOpen) return;
    const hiddenSections = trigger === more;
    const contents = sections.filter(section => !section.host.hidden && (hiddenSections ? section.element.hidden : section.caption === trigger));
    let count = 0;
    for (const section of contents) {
      const group = document.createElement("section");
      group.className = "ribbon-menu-section";
      const heading = document.createElement("h3");
      heading.textContent = section.caption.textContent;
      const tools = document.createElement("div");
      tools.className = "ribbon-menu-tools";
      for (const command of section.commands.slice(hiddenSections ? 0 : section.visibleCount)) {
        command.hidden = false;
        tools.append(command);
        count++;
      }
      group.append(heading, tools);
      popup.append(group);
    }
    popupTrigger = trigger;
    trigger.setAttribute("aria-expanded", "true");
    popup.setAttribute("aria-label", hiddenSections ? "More ribbon sections" : trigger.textContent + " commands");
    popup.style.width = (count === 1 ? 220 : 360) + "px";
    popup.hidden = false;
    positionMenu(popup, trigger);
    popup.tabIndex = -1;
    (popup.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? popup).focus();
  };
  for (const trigger of [more, ...sections.map(section => section.caption)]) {
    trigger.onclick = () => openOverflow(trigger);
    trigger.onkeydown = event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      event.stopPropagation();
      openOverflow(trigger);
    };
  }
  // Close before invoking the command so a newly opened tool owns focus.
  popup.addEventListener("click", event => {
    if (event.target instanceof Element && event.target.closest("button:not(:disabled)")) closeOverflow(true);
  }, true);
  popup.onkeydown = event => {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      closeOverflow(true);
      return;
    }
    const commands = Array.from(popup.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    const index = commands.indexOf(document.activeElement as HTMLButtonElement);
    let next = index;
    switch (event.key) {
      case "ArrowLeft": case "ArrowUp": next--; break;
      case "ArrowRight": case "ArrowDown": next++; break;
      case "Home": next = 0; break;
      case "End": next = commands.length - 1; break;
      default: return;
    }
    event.preventDefault();
    commands[Math.max(0, Math.min(next, commands.length - 1))]?.focus();
  };
  const updateOverflowState = () => {
    let activeCollapsed = false;
    for (const section of sections) {
      section.caption.disabled = selector.disabled || section.visibleCount === section.commands.length;
      const active = section.commands.some((command, index) => command.getAttribute("aria-pressed") === "true" && (section.element.hidden || index >= section.visibleCount));
      section.caption.classList.toggle("has-active-command", active);
      activeCollapsed ||= !section.host.hidden && section.element.hidden && active;
    }
    more.disabled = selector.disabled;
    more.classList.toggle("has-active-command", activeCollapsed);
  };
  const layout = () => {
    if (!search.hidden) positionSearch();
    closeWorkbenchMenu(workbenchMenu.contains(document.activeElement));
    closeOverflow(popup.contains(document.activeElement));
    const focused = document.activeElement;
    const available = Math.max(0, gizmoBounds().left - 32 - root.getBoundingClientRect().left);
    const active = sections.filter(section => !section.host.hidden);
    root.style.maxWidth = "none";
    more.hidden = true;
    for (const section of sections) {
      section.element.hidden = false;
      section.visibleCount = section.commands.length;
      if (section.columns) section.tools.style.setProperty("--ribbon-columns", String(section.columns));
      section.commands.forEach(command => command.hidden = false);
    }
    updateOverflowState();
    // Keep the full Solid ribbon accessible before collapsing its Assembly commands.
    root.classList.remove("compact-solid");
    if (!solid.hidden && root.getBoundingClientRect().width > available) root.classList.add("compact-solid");
    // Reduce the largest sections together, retaining at least three icon columns.
    for (let columns = Math.max(3, ...active.map(section => section.columns)); columns > 3 && root.getBoundingClientRect().width > available;) {
      columns--;
      for (const section of active) {
        if (!section.columns) continue;
        section.visibleCount = Math.min(section.commands.length, columns * 2);
        section.tools.style.setProperty("--ribbon-columns", String(Math.min(section.columns, columns)));
        section.commands.forEach((command, index) => command.hidden = index >= section.visibleCount);
      }
      updateOverflowState();
    }
    if (root.getBoundingClientRect().width > available) {
      more.hidden = false;
      for (const section of [...active].reverse()) {
        section.element.hidden = true;
        if (root.getBoundingClientRect().width <= available) break;
      }
    }
    // Keep the reserved space responsive even before the next observer callback.
    root.style.maxWidth = `calc(100% - ${root.parentElement!.getBoundingClientRect().width - available}px)`;
    updateOverflowState();
    if (focused instanceof HTMLElement && root.contains(focused) && !focused.getClientRects().length) {
      const section = sections.find(section => section.commands.includes(focused as HTMLButtonElement) || section.caption === focused);
      (section?.element.hidden ? more : section?.caption ?? selector).focus();
    }
  };
  let layoutFrame = 0;
  const scheduleLayout = () => {
    cancelAnimationFrame(layoutFrame);
    layoutFrame = requestAnimationFrame(layout);
  };
  const observer = new ResizeObserver(scheduleLayout);
  observer.observe(root.parentElement!);
  observer.observe(viewport);
  observer.observe(viewControls);
  window.addEventListener("resize", scheduleLayout);

  return {
    openSearch() {
      if (selector.disabled || !search.hidden) return;
      searchSections = sections.filter(section => !section.host.hidden);
      if (selector.value !== "sketch" && selector.value !== "cam") {
        searchSections.push(...modelingSections.filter(section => section.host.hidden));
      }
      searchOrigin = pointer;
      search.style.maxHeight = "";
      input.value = "";
      search.hidden = false;
      updateSearch();
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      input.focus({ preventScroll: true });
    },
    render(workbench: Workbench, tool: SketchTool | undefined, busy: boolean, hasDocument: boolean) {
      const changed = selector.value !== workbench;
      if (changed || busy || !hasDocument) { closeWorkbenchMenu(); closeOverflow(); closeSearch(); }
      selector.value = workbench;
      selector.disabled = busy || !hasDocument;
      selector.setAttribute("aria-label", "Workbench: " + title(workbench));
      if (changed || workbenchIcon.getAttribute("src") !== workbenches[workbench]) {
        workbenchIcon.src = workbenches[workbench];
        paintImage(workbenchIcon);
      }
      workbenchName.textContent = title(workbench);
      root.querySelector<HTMLElement>("#sheetMetal-ribbon")!.hidden = workbench !== "sheetMetal";
      const notice = document.getElementById("development-notice")!;
      notice.hidden = !hasDocument || (workbench !== "sheetMetal" && workbench !== "cam");
      notice.textContent = title(workbench) + " is under heavy development and is not yet fully usable.";
      for (const command of root.querySelectorAll<HTMLButtonElement>("[data-sheet]")) command.disabled = selector.disabled || newSketch.disabled;
      for (const button of workbenchButtons) {
        const selected = button.value === workbench;
        button.setAttribute("aria-checked", String(selected));
        button.tabIndex = selected ? 0 : -1;
        button.disabled = selector.disabled;
      }
      root.querySelector<HTMLElement>("#cam-ribbon")!.hidden = workbench !== "cam";
      for (const command of root.querySelectorAll<HTMLButtonElement>("[data-cam]")) command.disabled=selector.disabled;
      root.querySelector<HTMLElement>("#mesh-ribbon")!.hidden = workbench !== "mesh";
      root.querySelector<HTMLElement>("#support-ribbon")!.hidden = workbench !== "3d";
      for(const id of ["construction-ribbon","configuration-ribbon"]) root.querySelector<HTMLElement>("#"+id)!.hidden=workbench==="3d" || workbench==="mesh" || workbench==="cam";
      root.querySelector<HTMLElement>("#surface-ribbon")!.hidden = workbench !== "surface";
      solid.hidden = workbench !== "solid";
      sketch.hidden = workbench !== "sketch";
      toolsRibbon.hidden = workbench !== "solid";
      for (const command of sketchLinks) command.disabled = newSketch.disabled;
      root.setAttribute("aria-label", title(workbench) + " workbench");
      for (const button of buttons) {
        button.disabled = busy || !tool?.sketch || tool.pickingSupport;
        if (button.dataset.constraint) {
          const kind = button.dataset.constraint as ConstraintKind;
          button.disabled ||= tool?.constraint !== kind && tool?.constraintState(kind) === "invalid";
          button.setAttribute("aria-pressed", String(tool?.constraint === kind));
        }
        if (button.dataset.tool) button.setAttribute("aria-pressed", String(tool?.tool === button.dataset.tool));
      }
      if (changed) layout();
      else updateOverflowState();
    },
  };
}
