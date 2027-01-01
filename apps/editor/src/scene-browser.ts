import "./scene-browser.css";
import { editorTheme, ribbonImage } from "./theme";
import { readUiSetting, writeUiSetting } from "./ui-settings";

export type BrowserTab = "Parts" | "Construction" | "Bodies" | "Sketches";
export type TreeNode = {
  id: string;
  label: string;
  kind: "part" | "relationship" | "frame" | "group" | "body" | "sketch" | "region" | "plane" | "axis" | "point" | "helix";
  children?: TreeNode[];
  visible?: boolean;
  selected?: boolean;
  grounded?: boolean;
  mesh?: boolean;
  surface?: boolean;
  /** Stable expansion key when a runtime ID changes after reopening a model. */
  stateKey?: string;
};
type Callbacks = {
  properties?(key:string): (()=>void) | undefined;
  renameAction?(node: TreeNode): (() => void) | undefined;
  removeAction?(id: string): (() => void) | undefined;
  partActions?(id:string):{label:string;run:()=>void}[];
  exportActions?(id:string):{label:string;run:()=>void}[];
  onTab(tab: BrowserTab): void;
  onSelect(id: string, additive: boolean): void;
  onActivate?(id: string): void;
  onVisibility(id: string | undefined, visible: boolean): void;
  onFind(id: string): void;
  onHighlightTimeline(id: string): void;
  canHighlightTimeline(id: string): boolean;
};
const tabNames: BrowserTab[] = ["Parts", "Construction", "Bodies", "Sketches"];
const icons = { relationship:"assembly-joint",frame:"origin", helix:"helix", part: "components", group: "folder", body: "scene", sketch: "sketch", region: "sketch", plane: "construction-plane", axis: "axis", point: "construction-point" };
const artwork = import.meta.glob<string>("./icons/{assembly-joint,origin,helix,components,folder,scene,sketch,construction,construction-plane,construction-point,axis,mesh-body,surface-body,part-ground}.svg",
  { query: "?raw", import: "default", eager: true });
const sources = import.meta.glob<string>("./icons/{assembly-joint,origin,helix,components,folder,scene,sketch,construction,construction-plane,construction-point,axis,mesh-body,surface-body,part-ground}.svg",
  { query: "?url", import: "default", eager: true });

export function initSceneBrowser(callbacks: Callbacks) {
  const browser = document.querySelector<HTMLElement>("#scene-browser")!;
  const layout = browser.parentElement!;
  const toggle = browser.querySelector<HTMLButtonElement>("#toggle-browser")!;
  const tabs = browser.querySelector<HTMLElement>("#browser-tabs")!;
  const caption = browser.querySelector<HTMLElement>("#browser-caption")!;
  const category = caption.querySelector("h3")!;
  const count = caption.querySelector(".browser-count")!;
  const categoryVisibility = caption.querySelector<HTMLButtonElement>(".tree-visibility")!;
  const content = browser.querySelector<HTMLElement>("#browser-content")!;
  const resize = browser.querySelector<HTMLElement>("#browser-resize")!;
  const tree = document.createElement("ul");
  tree.id = "object-list";
  tree.className = "scene-tree";
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-multiselectable", "true");
  content.replaceChildren(tree);
  const themed = new Map<string, string>();
  editorTheme.onRibbonChange(() => {
    // Recolor each asset once, even when hundreds of rows share the same icon.
    for (const [file, svg] of Object.entries(artwork)) {
      const name = file.slice("./icons/".length, -4);
      themed.set(name, ribbonImage(svg, name === "mesh-body" ? "mesh" : name === "construction" ? "axes" : "icon"));
    }
    for (const img of browser.querySelectorAll<HTMLImageElement>("img[data-icon]")) {
      const url = themed.get(img.dataset.icon!)!;
      // The screenshot renderer reads src directly, including in WKWebView.
      if (img.closest('[role="tab"]')) img.src = url;
      else img.srcset = url;
    }
  });

  const savedTab = readUiSetting<unknown>("browser.tab", "Bodies");
  let initialTab: BrowserTab = savedTab === "Components" ? "Parts" : tabNames.includes(savedTab as BrowserTab) ? savedTab as BrowserTab : "Bodies";
  const savedWidth = readUiSetting<unknown>("browser.width", 280);
  let requestedWidth = typeof savedWidth === "number" && Number.isFinite(savedWidth) ? savedWidth : 280;
  let width = requestedWidth;
  let activeTab: BrowserTab = initialTab;
  let nodes: TreeNode[] = [];
  let disabled = false;
  let selectionDisabled = false;
  let picking = false;
  let documentKey = "default";
  let focusedId: string | undefined;
  const selectedByDocument = new Map<string, string | undefined>();
  const expandedByDocument = new Map<string, Record<string, boolean>>();
  const scrollByDocument = new Map<string, number>();
  const buttons = new Map<string, HTMLButtonElement>();
  const branches = new Map<string, { parent?: string; children: string[]; key: string; item: HTMLLIElement }>();

  let menu: HTMLElement | undefined;
  const closeMenu = () => { menu?.remove(); menu = undefined; };
  document.addEventListener("pointerdown", event => { if (menu && !menu.contains(event.target as Node)) closeMenu(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && menu) { closeMenu(); } });
  function openMenu(event:MouseEvent, rows:readonly (readonly [string,()=>void,boolean])[]) {
    closeMenu();
    menu = document.createElement("div");
    menu.className = browser.contains(event.target as Node) ? "timeline-menu browser-menu" : "timeline-menu";
    menu.setAttribute("role", "menu");
    for (const [label,action,enabled] of rows) {
      const button = document.createElement("button"); button.type = "button"; button.textContent = label;
      button.setAttribute("role", "menuitem"); button.disabled = !enabled;
      button.onclick = () => { closeMenu(); action(); };
      menu.append(button);
    }
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = Math.max(0, Math.min(event.clientX, window.innerWidth - rect.width)) + "px";
    menu.style.top = Math.max(0, Math.min(event.clientY, window.innerHeight - rect.height)) + "px";
    menu.querySelector<HTMLButtonElement>("button")?.focus();
  }
  function showPropertiesMenu(event:MouseEvent,key:string) {
    const run=callbacks.properties?.(key);
    if(!run) return;
    event.preventDefault();
    openMenu(event,[["Properties",run,true]]);
  }
  browser.addEventListener("contextmenu", event => {
    event.preventDefault();
    closeMenu();
    if (disabled) return;
    const item = (event.target as HTMLElement).closest<HTMLLIElement>(".scene-tree-item");
    const id = item?.dataset.nodeId;
    const findNode = (items: TreeNode[]): TreeNode | undefined => {
      for (const node of items) { if (node.id === id) return node; const found = findNode(node.children ?? []); if (found) return found; }
    };
    const node = findNode(nodes);
    if (!node || !["relationship","part","body", "sketch", "region", "plane", "axis", "point", "helix"].includes(node.kind)) return;
    const genericActions = [
      ["Find in viewport", () => callbacks.onFind(node.id), true],
      ["Highlight in timeline", () => callbacks.onHighlightTimeline(node.id), callbacks.canHighlightTimeline(node.id)],
    ] as const;
    const actions = [...callbacks.partActions?.(node.id) ?? [], ...callbacks.exportActions?.(node.id) ?? []];
    const rename = callbacks.renameAction?.(node);
    if (rename) actions.unshift({ label: "Rename", run: rename });
    const remove = callbacks.removeAction?.(node.id);
    if (remove) actions.push({ label: "Remove", run: remove });
    const properties = node.kind==="body" && !node.mesh && callbacks.properties?.(node.id);
    if(properties) actions.unshift({label:"Properties",run:properties});
    openMenu(event,[...actions.map(item=>[item.label,item.run,true] as const),...(node.kind==="part"||node.kind==="relationship"?[]:genericActions)]);
  });

  const setCollapsed = (collapsed: boolean) => {
    const key = documentKey + "/" + activeTab;
    if (!content.hidden) scrollByDocument.set(key, content.scrollTop);
    layout.classList.toggle("browser-collapsed", collapsed);
    tabs.hidden = caption.hidden = content.hidden = resize.hidden = collapsed;
    if (!collapsed) content.scrollTop = scrollByDocument.get(key) ?? 0;
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.title = collapsed ? "Expand scene browser" : "Collapse scene browser";
    toggle.setAttribute("aria-label", toggle.title);
  };
  setCollapsed(readUiSetting<unknown>("browser.collapsed", false) === true);
  toggle.onclick = () => {
    const collapsed = !layout.classList.contains("browser-collapsed");
    setCollapsed(collapsed);
    writeUiSetting("browser.collapsed", collapsed);
  };
  content.onscroll = () => {
    if (!content.hidden) scrollByDocument.set(documentKey + "/" + activeTab, content.scrollTop);
  };

  const tabButtons = [...tabs.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  for (const tab of tabButtons) {
    tab.onclick = () => {
      const name = tabNames.find((name) => tab.id === name.toLowerCase() + "-tab");
      if (name) callbacks.onTab(name);
    };
  }
  tabs.onkeydown = (event) => {
    const current = tabButtons.indexOf(event.target as HTMLButtonElement);
    const offset = { ArrowLeft: -1, ArrowRight: 1, Home: -current, End: tabButtons.length - 1 - current }[event.key];
    if (current < 0 || offset === undefined) return;
    event.preventDefault();
    const next = tabButtons[(current + offset + tabButtons.length) % tabButtons.length];
    next.click();
    next.focus();
  };

  const setWidth = (requested: number) => {
    const maximum = Math.max(280, Math.floor(layout.clientWidth * 0.55));
    width = Math.min(maximum, Math.max(280, requested));
    layout.style.setProperty("--browser-width", width + "px");
    resize.setAttribute("aria-valuenow", String(width));
    resize.setAttribute("aria-valuemax", String(maximum));
  };
  let dragStartX = 0;
  let dragStartWidth = 0;
  resize.onpointerdown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragStartX = event.clientX;
    dragStartWidth = width;
    resize.setPointerCapture(event.pointerId);
    resize.focus();
  };
  resize.onpointermove = (event) => {
    if (!resize.hasPointerCapture(event.pointerId)) return;
    setWidth(dragStartWidth + event.clientX - dragStartX);
    requestedWidth = width;
  };
  resize.onpointerup = (event) => {
    if (!resize.hasPointerCapture(event.pointerId)) return;
    resize.releasePointerCapture(event.pointerId);
    writeUiSetting("browser.width", requestedWidth);
  };
  resize.onkeydown = (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setWidth(width + (event.key === "ArrowLeft" ? -10 : 10));
    requestedWidth = width;
    writeUiSetting("browser.width", requestedWidth);
  };
  new ResizeObserver(() => setWidth(requestedWidth)).observe(layout);
  setWidth(requestedWidth);

  function expanded() {
    let state = expandedByDocument.get(documentKey);
    if (!state) {
      const stored = readUiSetting<unknown>("browser.tree." + documentKey, {});
      state = Object.create(null) as Record<string, boolean>;
      if (stored && typeof stored === "object" && !Array.isArray(stored)) {
        // Earlier versions stored real branches under a synthetic document row.
        for (const [key, value] of Object.entries(stored)) {
          if (typeof value === "boolean") state[key.replace(/^(\w+)\/\1\/root\//, "$1/")] = value;
        }
      }
      expandedByDocument.set(documentKey, state);
    }
    return state;
  }

  function setExpanded(id: string, open: boolean) {
    const branch = branches.get(id);
    if (!branch?.children.length) return;
    expanded()[branch.key] = open;
    writeUiSetting("browser.tree." + documentKey, expanded());
    draw();
    buttons.get(id)?.focus();
  }

  function focus(id: string | undefined) {
    if (!id) return;
    focusedId = id;
    for (const [key, button] of buttons) button.tabIndex = key === id ? 0 : -1;
    buttons.get(id)?.focus();
  }

  function draw(scrollTop = content.scrollTop) {
    const previous = document.activeElement instanceof HTMLElement && tree.contains(document.activeElement)
      ? { id: document.activeElement.dataset.nodeId, action: document.activeElement.dataset.action }
      : undefined;
    buttons.clear();
    branches.clear();
    const state = expanded();
    const rows = (items: TreeNode[], parent?: string, path: string = activeTab): HTMLLIElement[] => items.map((node) => {
      const key = path + "/" + (node.stateKey ?? node.id);
      const item = document.createElement("li");
      item.setAttribute("role", "treeitem");
      item.setAttribute("aria-label", node.label);
      item.dataset.nodeId = node.id;
      item.className = "scene-tree-item";
      const children = node.children ?? [];
      const isObject = node.kind !== "group";
      if (isObject) item.setAttribute("aria-selected", String(!!node.selected));
      if(node.kind==="frame" && state[key]===undefined)state[key]=false;
      const open = state[key] !== false;
      if (children.length) item.setAttribute("aria-expanded", String(open));
      branches.set(node.id, { parent, children: children.map((child) => child.id), key, item });

      const row = document.createElement("div");
      row.className = "scene-tree-row";
      row.classList.toggle("is-hidden", node.visible === false);
      row.classList.toggle("is-selected", !!node.selected);
      const expander = document.createElement("button");
      expander.type = "button";
      expander.className = "tree-expand";
      expander.dataset.nodeId = node.id;
      expander.dataset.action = "expand";
      expander.setAttribute("aria-label", (open ? "Collapse " : "Expand ") + node.label);
      expander.setAttribute("aria-expanded", String(open));
      expander.disabled = (disabled && !picking) || !children.length;
      expander.tabIndex = -1;
      expander.classList.toggle("is-empty", !children.length);
      expander.onclick = () => setExpanded(node.id, !open);

      const visibility = document.createElement("button");
      visibility.type = "button";
      visibility.className = "tree-visibility";
      visibility.dataset.nodeId = node.id;
      visibility.dataset.action = "visibility";
      visibility.disabled = disabled;
      visibility.hidden=node.kind==="relationship"||node.id==="@relationships";
      visibility.setAttribute("aria-label", (node.visible === false ? "Show " : "Hide ") + node.label);
      visibility.setAttribute("aria-pressed", String(node.visible !== false));
      visibility.title = visibility.getAttribute("aria-label")!;
      visibility.onclick = () => callbacks.onVisibility(node.id, node.visible === false);

      const label = document.createElement("button");
      label.type = "button";
      label.className = "tree-label" + (isObject ? " object-row" : "");
      label.dataset.nodeId = node.id;
      label.dataset.action = "select";
      label.title = node.label;
      label.disabled = (disabled && !picking) || selectionDisabled;
      if (isObject) label.setAttribute("aria-pressed", String(!!node.selected));
      label.tabIndex = -1;
      const icon = document.createElement("img");
      const name = node.surface ? "surface-body" : node.mesh ? "mesh-body" : node.grounded ? "part-ground" : icons[node.kind];
      icon.dataset.icon = name;
      icon.srcset = themed.get(name)!;
      icon.src = sources[`./icons/${name}.svg`];
      if (node.grounded) icon.title = "Grounded";
      icon.setAttribute("aria-hidden", "true");
      icon.alt = "";
      const text = document.createElement("span");
      text.textContent = node.label;
      label.append(icon, text);
      label.ondblclick = () => { if (!disabled) callbacks.onActivate?.(node.id); };
      label.onclick = (event) => {
        focusedId = node.id;
        if (isObject) callbacks.onSelect(node.id, event.shiftKey);
        else if (children.length) setExpanded(node.id, !open);
      };
      label.onfocus = () => {
        focusedId = node.id;
        for (const [id, button] of buttons) button.tabIndex = id === node.id ? 0 : -1;
      };
      buttons.set(node.id, label);
      row.append(expander, label, visibility);
      item.append(row);
      if (children.length) {
        const group = document.createElement("ul");
        group.setAttribute("role", "group");
        group.hidden = !open;
        group.append(...rows(children, node.id, key));
        item.append(group);
      }
      return item;
    });
    tree.replaceChildren(...rows(nodes));
    tree.setAttribute("aria-label", activeTab);
    if (!nodes.length) {
      const empty = document.createElement("li");
      empty.className = "empty";
      empty.setAttribute("role", "none");
      empty.textContent = "No " + activeTab.toLowerCase();
      tree.append(empty);
    }
    // Keep a keyboard entry point when a document is loaded with the card collapsed.
    const visible = [...buttons].filter(([, button]) => !button.closest("ul[hidden]"));
    const selected = selectedByDocument.get(documentKey + "/" + activeTab);
    const focusId = [focusedId, selected, visible[0]?.[0]].find((id) => visible.some(([key]) => key === id));
    if (focusId) buttons.get(focusId)!.tabIndex = 0;
    if (previous?.id) {
      const item = branches.get(previous.id)?.item;
      const target = [...(item?.firstElementChild?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
        .find((button) => button.dataset.action === previous.action && !button.disabled);
      if (target && !target.closest("[hidden]")) target.focus({ preventScroll: true });
    }
    if (!content.hidden) content.scrollTop = scrollTop;
  }

  tree.onkeydown = (event) => {
    const target = event.target as HTMLElement;
    if (!target.classList.contains("tree-label")) return;
    const id = target.dataset.nodeId!;
    const branch = branches.get(id)!;
    const visible = [...buttons].filter(([, button]) => !button.closest("[hidden]")).map(([id]) => id);
    const index = visible.indexOf(id);
    switch (event.key) {
      case "ArrowDown": focus(visible[Math.min(index + 1, visible.length - 1)]); break;
      case "ArrowUp": focus(visible[Math.max(index - 1, 0)]); break;
      case "Home": focus(visible[0]); break;
      case "End": focus(visible.at(-1)); break;
      case "ArrowRight":
        if (branch.children.length && expanded()[branch.key] === false) setExpanded(id, true);
        else focus(branch.children[0]);
        break;
      case "ArrowLeft":
        if (branch.children.length && expanded()[branch.key] !== false) setExpanded(id, false);
        else focus(branch.parent);
        break;
      default: return;
    }
    event.preventDefault();
  };

  function render(tab: BrowserTab, nextNodes: TreeNode[], nextDisabled = false, nextDocumentKey = "default", nextSelectionDisabled = false, nextPicking = false) {
    picking = nextPicking;
    if (!content.hidden) scrollByDocument.set(documentKey + "/" + activeTab, content.scrollTop);
    if (activeTab !== tab || documentKey !== nextDocumentKey) closeMenu();
    activeTab = tab;
    nodes = nextNodes;
    category.textContent = tab;
    const objects=tab==="Parts"?nodes.filter(node=>node.kind==="part"):nodes;
    count.textContent = String(objects.length);
    const anyVisible = objects.some(node => node.visible);
    categoryVisibility.onclick = () => callbacks.onVisibility(undefined, !anyVisible);
    categoryVisibility.disabled = nextDisabled || !objects.length;
    categoryVisibility.title = (anyVisible ? "Hide all " : "Show all ") + tab.toLowerCase();
    categoryVisibility.setAttribute("aria-label", categoryVisibility.title);
    categoryVisibility.setAttribute("aria-pressed", String(anyVisible));
    disabled = nextDisabled;
    selectionDisabled = nextSelectionDisabled;
    if (documentKey !== nextDocumentKey) focusedId = undefined;
    documentKey = nextDocumentKey;
    const state = expanded();
    const selectionKey = documentKey + "/" + activeTab;
    const previousSelected = selectedByDocument.get(selectionKey);
    let nextSelected: string | undefined;
    let revealed = false;
    const revealSelection = (items: TreeNode[], parents: string[], path: string) => {
      for (const node of items) {
        const key = path + "/" + (node.stateKey ?? node.id);
        if (node.selected) {
          nextSelected = node.id;
          if (node.id !== previousSelected) for (const parent of parents) {
            if (state[parent] === false) { state[parent] = true; revealed = true; }
          }
        }
        if (node.children) revealSelection(node.children, [...parents, key], key);
      }
    };
    revealSelection(nodes, [], activeTab);
    selectedByDocument.set(selectionKey, nextSelected);
    if (revealed) writeUiSetting("browser.tree." + documentKey, state);
    writeUiSetting("browser.tab", activeTab);
    for (const tabButton of tabButtons) {
      const selected = tabButton.id === activeTab.toLowerCase() + "-tab";
      tabButton.setAttribute("aria-selected", String(selected));
      tabButton.tabIndex = selected ? 0 : -1;
    }
    content.setAttribute("aria-labelledby", activeTab.toLowerCase() + "-tab");
    draw(scrollByDocument.get(selectionKey) ?? 0);
  }

  function reset() {
    initialTab = "Bodies";
    requestedWidth = 280;
    setWidth(requestedWidth);
    setCollapsed(false);
    expandedByDocument.clear();
    selectedByDocument.clear();
    scrollByDocument.clear();
    content.scrollTop = 0;
    focusedId = undefined;
    callbacks.onTab("Bodies");
  }
  window.addEventListener("pamatcad:reset-ui", reset);
  return { showPropertiesMenu, get initialTab() { return initialTab; }, get activeTab() { return activeTab; }, render, reset };
}
