// Shared by the settings registry, CSS, canvas labels and WebGL materials.
const editorRoles = {
  foreground: ["Windows", "Text", "#293740", "#e1e7ed"],
  foregroundMuted: ["Windows", "Secondary text", "#5f707f", "#aab6c2"],
  foregroundStrong: ["Windows", "Strong text", "#192934", "#f0f5fa"],
  panelBackground: ["Windows", "Panel background", "#ffffff", "#252c34"],
  border: ["Windows", "Border and dividers", "#d0dae2", "#414c58"],
  shadow: ["Windows", "Window shadow", "#1f3140", "#080f18"],
  homeBackground: ["Windows", "Home background", "#f3f6f9", "#191f26"],
  inverseBackground: ["Windows", "Status background", "#ffffff", "#20272f"],
  inverseForeground: ["Windows", "Status text", "#293740", "#e1e7ed"],
  inverseHover: ["Windows", "Status hover", "#edf2f6", "#36414d"],
  fieldBackground: ["Controls", "Input background", "#f9fbfc", "#1c232b"],
  fieldBorder: ["Controls", "Input border", "#a4b4c3", "#596979"],
  hoverBackground: ["Controls", "Hover", "#edf2f6", "#36414d"],
  activeBackground: ["Controls", "Pressed", "#dce8f4", "#40576e"],
  selectionBackground: ["Controls", "Selected background", "#e5eef7", "#34495e"],
  selectionForeground: ["Controls", "Selected text", "#324e6b", "#d2e7fb"],
  accent: ["Controls", "Accent background", "#dce8f4", "#34495e"],
  accentHover: ["Controls", "Accent hover", "#d0e0ef", "#40576e"],
  accentPressed: ["Controls", "Accent pressed", "#c2d5e8", "#496481"],
  accentBorder: ["Controls", "Focus and outlines", "#54789b", "#9bcaff"],
  onAccent: ["Controls", "Accent text", "#324e6b", "#d2e7fb"],
  primary: ["Controls", "Primary action", "#405f80", "#a4caf0"],
  onPrimary: ["Controls", "Primary action text", "#ffffff", "#162538"],
  success: ["Feedback", "Success", "#417254", "#94c7a2"],
  warning: ["Feedback", "Warning", "#865514", "#f0bd76"],
  error: ["Feedback", "Error", "#ae3939", "#ff9583"],
  timelineBackground: ["Timeline", "Background", "#ffffff", "#252c34"],
  timelineBranch: ["Timeline", "Current branch", "#e5eef7", "#34495e"],
  timelineConnector: ["Timeline", "Branch connectors", "#8396a7", "#8799aa"],
  timelineCursor: ["Timeline", "Playback marker", "#405f80", "#a4caf0"],
  timelineSelected: ["Timeline", "Selected feature", "#d2e3f3", "#40576e"],
  background: ["Viewport", "Background", "#f9fbfc", "#191f26"],
  grid: ["Viewport", "Grid lines", "#e3eaf0", "#2c3641"],
  gridMajor: ["Viewport", "Major grid lines", "#bac5cd", "#414c58"],
  axisX: ["Viewport", "X axis", "#a4555d", "#ee939b"],
  axisY: ["Viewport", "Y axis", "#557b62", "#94c7a2"],
  axisZ: ["Viewport", "Z axis", "#42668b", "#9fcaff"],
  gizmoFace: ["Viewport", "View cube faces", "#edf1f3", "#465564"],
  gizmoEdge: ["Viewport", "View cube edges", "#81909b", "#9daebd"],
  handle: ["Viewport", "Handle", "#edbc88", "#e1a56f"],
  handleEdge: ["Viewport", "Handle outline", "#815a36", "#ffd19d"],
  light: ["Viewport", "Light", "#ffffff", "#ffffff"],
  groundLight: ["Viewport", "Ground light", "#bfc5c9", "#b4beca"],
  surface: ["Model", "Fallback surface", "#cbd5de", "#b6c4d2"],
  edge: ["Model", "Solid edge", "#657889", "#415161"],
  meshSurface: ["Model", "Mesh facets", "#929dc5", "#929dc5"],
  meshEdge: ["Model", "Mesh edges", "#394977", "#394977"],
  selection: ["Model", "Selected face tint", "#82aeda", "#598fc9"],
  measureSelection: ["Model", "Measure selection", "#d55e00", "#ffae6b"],
  highlight: ["Model", "Selected edge and sketch geometry", "#315e8b", "#a2d0ff"],
  preview: ["Model", "Preview surface", "#adbecd", "#93a7ba"],
  previewEdge: ["Model", "Preview edge", "#536974", "#35495c"],
  construction: ["Model", "Construction plane", "#a8c4df", "#88b4df"],
  constructionEdge: ["Model", "Construction edge", "#537596", "#95bde3"],
  sketch: ["Sketch", "Profile", "#d8e6f2", "#47617b"],
  sketchEdge: ["Sketch", "Inactive lines", "#6082a2", "#99bbdc"],
  sketchProjected: ["Sketch", "Projected", "#89579c", "#d5a5ea"],
  sketchRelated: ["Sketch", "Related geometry", "#966138", "#e9b681"],
  sketchPatternOutput: ["Sketch", "Pattern output", "#45678b", "#97bfe8"],
  sketchAnnotation: ["Sketch", "Dimension lines and driven values", "#526777", "#c0cfdd"],
  sketchConstraint: ["Sketch", "Constraint symbols", "#657889", "#a9bacb"],
  cursorStroke: ["Sketch", "Cursor stroke", "#192934", "#f0f5fa"],
  cursorHalo: ["Sketch", "Cursor halo", "#ffffff", "#192934"],
  cursorConstraint: ["Sketch", "Constraint cursor", "#516473", "#c0cfdd"],
  cursorHighlight: ["Sketch", "Cursor highlight", "#315e8b", "#a2d0ff"],
  materialLight: ["Materials", "Preview light", "#ffffff", "#ffffff"],
  materialGround: ["Materials", "Ground light", "#909da7", "#909da7"],
  materialGrid: ["Materials", "Preview grid", "#a2b1ba", "#526273"],
  materialMajorGrid: ["Materials", "Preview grid axes", "#779096", "#8799aa"],
  camStock: ["CAM", "Stock", "#52a594", "#71cbbc"],
  camFixture: ["CAM", "Fixture", "#ffcf00", "#ffda6f"],
  camClearance: ["CAM", "Fixture clearance", "#f0b800", "#efbd58"],
  camRapid: ["CAM", "Rapid", "#e89327", "#ffb454"],
  camRetract: ["CAM", "Retract", "#e89327", "#ffb454"],
  camPlunge: ["CAM", "Plunge", "#932bbc", "#d99bff"],
  camRamp: ["CAM", "Ramp", "#199053", "#65d594"],
  camCut: ["CAM", "Cut", "#0075db", "#73bafa"],
  camLead: ["CAM", "Lead", "#139792", "#68d4ca"],
  camSimulation: ["CAM", "Simulated stock", "#b8c9c4", "#9aaeb0"],
  camTool: ["CAM", "Cutter", "#1870a8", "#689ecd"],
  sketchDimension: ["Sketch", "Driving values", "#192934", "#f0f5fa"],
  sketchBackground: ["Sketch", "Background solids", "#e2e9ef", "#485562"],
  unconstrained: ["Sketch", "Unconstrained", "#3676b4", "#75b6f2"],
  partiallyConstrained: ["Sketch", "Partially constrained", "#337a80", "#7fc5c9"],
  constrained: ["Sketch", "Fully constrained", "#1b2935", "#edf3fa"],
  fixed: ["Sketch", "Fixed", "#655590", "#b0a7eb"],
  geometryHighlight: ["Sketch", "Constraint status highlight", "#927035", "#efbf78"],
} as const;

type EditorRole = keyof typeof editorRoles;
const editorKeys = Object.keys(editorRoles) as EditorRole[];
type EditorColors = Record<EditorRole, string>;

export interface ThemeDefinition {
  readonly colors: Readonly<EditorColors>;
  readonly opacity: {
    readonly disabled: number;
    readonly occluded: number;
    readonly fill: number;
    readonly construction: number;
    readonly selectedFill: number;
    readonly preview: number;
    readonly shadow: number;
    readonly backdrop: number;
  };
  readonly typography: {
    readonly fontFamily: string;
    readonly monoFontFamily: string;
  };
}

// Semantic roles shared by CSS, canvas labels and WebGL materials.
export const lightTheme: ThemeDefinition = {
  colors: Object.fromEntries(editorKeys.map(key => [key, editorRoles[key][2]])) as EditorColors,
  opacity: {
    disabled: 0.43,
    occluded: 0.35,
    fill: 0.38,
    construction: 0.15,
    selectedFill: 0.55,
    preview: 1,
    shadow: 0.10,
    backdrop: 0.33,
  },
  typography: {
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    monoFontFamily: "ui-monospace, monospace",
  },
};

export const darkTheme: ThemeDefinition = {
  ...lightTheme,
  colors: Object.fromEntries(editorKeys.map(key => [key, editorRoles[key][3]])) as EditorColors,
};

export function themeVariables(theme: ThemeDefinition): [string, string][] {
  return Object.entries(theme).flatMap(([group, tokens]) =>
    Object.entries(tokens).map(([name, value]): [string, string] => {
      const key = name.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
      return ["--" + key + (group === "opacity" ? "-opacity" : ""), String(value)];
    }),
  );
}

// One entry per editable color. The two values are Slate Light and Slate Dark.
export const ribbonRoles = {
  background: ["Ribbon", "Background", "#ffffff", "#252c34"],
  border: ["Ribbon", "Border", "#d0dae2", "#414c58"],
  divider: ["Ribbon", "Section divider", "#d0dae2", "#414c58"],
  shadow: ["Ribbon", "Shadow", "#1f3140", "#080f18"],
  navigatorBackground: ["Navigator", "Background", "#ffffff", "#252c34"],
  navigatorBorder: ["Navigator", "Border and dividers", "#d0dae2", "#414c58"],
  navigatorText: ["Navigator", "Text", "#293740", "#e1e7ed"],
  navigatorMuted: ["Navigator", "Count and hidden objects", "#647583", "#aab6c2"],
  navigatorControls: ["Navigator", "Visibility and arrows", "#586c7a", "#b4c3d3"],
  navigatorHover: ["Navigator", "Hover background", "#edf2f6", "#36414d"],
  navigatorSelected: ["Navigator", "Selected background", "#e9eff6", "#34495e"],
  navigatorSelectedText: ["Navigator", "Selected text", "#324e6b", "#d2e7fb"],
  navigatorAccent: ["Navigator", "Active tab and selection marker", "#486988", "#9bcaff"],
  navigatorAxisX: ["Navigator", "Construction icon X axis", "#a4555d", "#ee939b"],
  navigatorAxisY: ["Navigator", "Construction icon Y axis", "#557b62", "#94c7a2"],
  navigatorAxisZ: ["Navigator", "Construction icon Z axis", "#42668b", "#9fcaff"],
  text: ["Typography", "Command text", "#293740", "#e1e7ed"],
  muted: ["Typography", "Secondary text", "#586c7a", "#aab6c2"],
  caption: ["Typography", "Section caption", "#586c7a", "#aab6c2"],
  hover: ["Commands", "Hover background", "#edf2f6", "#36414d"],
  pressed: ["Commands", "Pressed background", "#d5e0eb", "#40576e"],
  selected: ["Commands", "Selected background", "#e9eef2", "#34495e"],
  selectedBorder: ["Commands", "Selected border", "#9eb3c8", "#6484a3"],
  selectedText: ["Commands", "Selected text", "#394f67", "#b6d6f5"],
  focus: ["Commands", "Keyboard focus", "#436383", "#9bcaff"],
  formulaSymbol: ["Controls", "Formula symbol", "#5f7590", "#a4caf0"],
  cameraTop: ["Icons", "Camera top face", "#eef2f6", "#8399ae"],
  cameraFront: ["Icons", "Camera front face", "#c8d3dd", "#5a728b"],
  cameraSide: ["Icons", "Camera side face", "#9cb0c3", "#354e68"],
  cameraOutline: ["Icons", "Camera outline", "#516473", "#b4c3d3"],
  machineTop: ["CAM", "Machine highlights", "#e4ebf0", "#a6bed6"],
  machineFrame: ["CAM", "Machine frame", "#94abc0", "#5a728b"],
  machineSide: ["CAM", "Machine sides", "#657f97", "#354e68"],
  machineOutline: ["CAM", "Machine outline", "#475e72", "#bdcddd"],
  machineBed: ["CAM", "Machine bed", "#ebc68c", "#c99b69"],
  machineSpindle: ["CAM", "Machine spindle", "#d58f42", "#ffc27d"],
  machineAxis: ["CAM", "Machine axes", "#365f88", "#b6dafe"],
  iconTop: ["Icons", "Top face", "#eef2f6", "#8399ae"],
  iconFront: ["Icons", "Front face", "#c8d3dd", "#5a728b"],
  iconSide: ["Icons", "Side face", "#9cb0c3", "#354e68"],
  iconOutline: ["Icons", "Outline", "#516473", "#b4c3d3"],
  iconHighlight: ["Icons", "Highlighted face", "#b2ceec", "#669ddb"],
  iconShade: ["Icons", "Highlighted side", "#88b0db", "#4079b6"],
  iconEdge: ["Icons", "Highlighted edge", "#385e88", "#b9dafe"],
  iconHandle: ["Icons", "Handle", "#dfac75", "#e1a56f"],
  iconHandleEdge: ["Icons", "Handle outline", "#8c592d", "#ffd19d"],
  iconSketch: ["Icons", "Sketch line", "#42668b", "#9fcaff"],
  iconSketchFill: ["Icons", "Sketch fill", "#cee2f5", "#3e6389"],
  iconMesh: ["Icons", "Mesh fill", "#a9b5de", "#626e9b"],
  iconFacet: ["Icons", "Mesh facet", "#d5daf5", "#909ac6"],
  iconMeshEdge: ["Icons", "Mesh edge", "#565b83", "#c3c4f6"],
  popup: ["Popovers", "Background", "#ffffff", "#262e37"],
  popupBorder: ["Popovers", "Border", "#cdd7df", "#485666"],
  popupTitle: ["Popovers", "Heading", "#293740", "#edf3fa"],
  popupText: ["Popovers", "Description", "#465968", "#c0cdd9"],
  artTop: ["Illustrations", "Top face", "#e4ebf0", "#8399ae"],
  artFront: ["Illustrations", "Front face", "#c4d2df", "#5a728b"],
  artSide: ["Illustrations", "Side face", "#94abc0", "#354e68"],
  artOutline: ["Illustrations", "Outline", "#475e72", "#bdcddd"],
  artHighlight: ["Illustrations", "Highlighted face", "#acceee", "#6095c9"],
  artEdge: ["Illustrations", "Highlighted edge", "#365f88", "#b6dafe"],
  artArrow: ["Illustrations", "Arrows and handles", "#986027", "#ffd19d"],
  // Preserve the saved ribbon keys, including its independent background and border.
  ...Object.fromEntries(editorKeys.map(key => ["editor." + key, editorRoles[key]])) as {
    [K in EditorRole as `editor.${K}`]: typeof editorRoles[K]
  },
} as const;
export type RibbonRole = keyof typeof ribbonRoles;
export const ribbonKeys = Object.keys(ribbonRoles) as RibbonRole[];
export type RibbonColors = Record<RibbonRole, string>;
export type RibbonTheme = { name: string; colors: RibbonColors };
const slateThemes: RibbonTheme[] = ["Slate Light", "Slate Dark"].map((name, i) => ({
  name, colors: Object.fromEntries(ribbonKeys.map(key => [key, ribbonRoles[key][i + 2]])) as RibbonColors,
}));

export const systemAppearance = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
export const automaticTheme: RibbonTheme = {
  name: "Auto",
  get colors() { return slateThemes[systemAppearance?.matches ? 1 : 0].colors; },
};
export const builtInThemes = [automaticTheme, ...slateThemes];

export const themesKey = "pamatcad.settings.themes";
export const hexColor = /^#[0-9a-f]{6}$/i;

export function readThemes() {
  const themes = [...builtInThemes];
  try {
    const stored = JSON.parse(localStorage.getItem(themesKey) ?? "null");
    let selected = stored?.active;
    if (Array.isArray(stored?.custom)) for (const item of stored.custom) {
      if (typeof item?.name !== "string" || !item.name.trim() || !item.colors) continue;
      let name = item.name.trim();
      // Preserve older user palettes named Auto when reserving this option.
      if (name.toLowerCase() === "auto") {
        name = "Auto copy";
        for (let i = 2; stored.custom.some((t: RibbonTheme) => t?.name?.toLowerCase?.() === name.toLowerCase()); i++) name = "Auto copy " + i;
        if (selected === item.name) selected = name;
      }
      if (themes.some(t => t.name.toLowerCase() === name.toLowerCase())) continue;
      // Fill missing roles in older copies from the closest built-in theme.
      const base = slateThemes.reduce((best, theme) => {
        const matches = (t: RibbonTheme) => ribbonKeys.filter(key => t.colors[key] === item.colors[key]).length;
        return matches(theme) > matches(best) ? theme : best;
      });
      const colors = { ...base.colors };
      for (const key of ribbonKeys) {
        const color = item.colors[key];
        if (typeof color === "string" && hexColor.test(color)) colors[key] = color;
      }
      themes.push({ name, colors });
    }
    return { themes, active: themes.find(t => t.name === selected) ?? themes[0] };
  } catch {
    return { themes, active: themes[0] };
  }
}

export const ribbonProperty = (key: RibbonRole) => (key.startsWith("navigator") ? "--" : "--ribbon-") + key.replace(/[A-Z]/g, c => "-" + c.toLowerCase());

export class EditorTheme {
  private current: ThemeDefinition;
  private ribbon = slateThemes[0].colors;
  private readonly ribbonListeners = new Set<(colors: RibbonColors) => void>();
  private readonly documents = new Set<Document>();
  private readonly listeners = new Set<(definition: ThemeDefinition) => void>();

  constructor(definition: ThemeDefinition = lightTheme) {
    this.current = definition;
  }

  get definition() {
    return this.current;
  }

  setPalette(colors: RibbonColors) {
    const previous = this.ribbonColors;
    const repaintIcons = ribbonKeys.some(key => !key.startsWith("editor.") && colors[key] !== previous[key]);
    this.ribbon = colors;
    const next = { ...this.current.colors };
    for (const key of editorKeys) next[key] = colors[`editor.${key}`];
    const changed = editorKeys.filter(key => next[key] !== this.current.colors[key]);
    if (changed.length) {
      this.current = { ...this.current, colors: next };
      for (const doc of this.documents) this.writeVariables(doc);
      // Avoid rebuilding scene overlays for UI-only edits.
      if (changed.some(key => ["Viewport", "Model", "Sketch", "CAM", "Materials"].includes(editorRoles[key][0]) ||
          key === "foreground" || key === "foregroundStrong" || key === "foregroundMuted" || key === "error" ||
          key === "accent" || key === "onAccent")) {
        for (const listener of this.listeners) listener(this.current);
      }
    }
    if (repaintIcons) this.updateRibbon();
  }

  private updateRibbon() {
    for (const doc of this.documents) this.writeRibbon(doc);
    for (const listener of this.ribbonListeners) listener(this.ribbonColors);
  }

  onRibbonChange(listener: (colors: RibbonColors) => void) {
    this.ribbonListeners.add(listener);
    listener(this.ribbonColors);
    return () => this.ribbonListeners.delete(listener);
  }

  get ribbonColors() {
    // Continue to honor programmatic editor-wide theme overrides on the default ribbon.
    if (this.ribbon !== slateThemes[0].colors || this.current === lightTheme) return this.ribbon;
    const colors = { ...this.ribbon };
    const overrides = {
      background: "panelBackground", text: "foreground", iconFront: "surface", iconSide: "preview",
      navigatorBackground: "panelBackground", navigatorText: "foreground",
      navigatorAxisX: "axisX", navigatorAxisY: "axisY", navigatorAxisZ: "axisZ",
      iconOutline: "edge", iconSketch: "sketchEdge", iconSketchFill: "sketch",
      iconHighlight: "selection", iconEdge: "highlight", iconHandle: "handle", iconHandleEdge: "handleEdge",
    } as const;
    for (const [key, source] of Object.entries(overrides)) {
      if (this.current.colors[source] !== lightTheme.colors[source]) colors[key as RibbonRole] = this.current.colors[source];
    }
    return colors;
  }

  private writeRibbon(doc: Document) {
    const colors = this.ribbonColors;
    for (const key of ribbonKeys) {
      if (!key.startsWith("editor.")) doc.documentElement.style.setProperty(ribbonProperty(key), colors[key]);
    }
  }

  set(definition: ThemeDefinition) {
    this.current = definition;
    for (const doc of this.documents) this.writeVariables(doc);
    this.updateRibbon();
    for (const listener of this.listeners) listener(definition);
  }

  // Returns cleanup for documents such as the detachable console window.
  apply(doc: Document) {
    this.documents.add(doc);
    this.writeVariables(doc);
    this.writeRibbon(doc);
    return () => { this.documents.delete(doc); };
  }

  subscribe(listener: (definition: ThemeDefinition) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private writeVariables(doc: Document) {
    const panel = this.current.colors.panelBackground;
    const rgb = /^#[\da-f]{6}$/i.test(panel) ? parseInt(panel.slice(1), 16) : 0xffffff;
    const [r, g, b] = [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
    const dark = r * 299 + g * 587 + b * 114 < 128000;
    doc.documentElement.style.colorScheme = dark ? "dark" : "light";
    doc.documentElement.toggleAttribute("data-dark", dark);
    for (const [name, value] of themeVariables(this.current)) {
      doc.documentElement.style.setProperty(name, value);
    }
  }
}

export const editorTheme = new EditorTheme();

export function updateSelectChevron(svg: string, foreground: string) {
  const arrow = svg.replace("currentColor", foreground).replace("<path", '<path transform="rotate(90 16 16)"');
  document.documentElement.style.setProperty("--select-chevron", `url("data:image/svg+xml,${encodeURIComponent(arrow)}")`);
}

// SVGs also ship as standalone documentation and Navigator assets. Translate
// their authored paints for themed controls, leaving paths and IDs intact.
const iconPaints: Record<string, RibbonRole> = {};
const illustrationPaints: Record<string, RibbonRole> = {};
function registerPaints(table: Record<string, RibbonRole>, roles: Partial<Record<RibbonRole, string>>) {
  for (const [key, values] of Object.entries(roles)) {
    for (const value of values.split(" ")) table["#" + value] = key as RibbonRole;
  }
}
const cameraPaints: Record<string, RibbonRole> = {};
const machinePaints: Record<string, RibbonRole> = {};
registerPaints(cameraPaints, {
  cameraTop: "e4e8ea", cameraFront: "ced3d5", cameraSide: "aebec3", cameraOutline: "65727b",
});
registerPaints(machinePaints, {
  machineTop: "b9ccd5 e0edf3", machineFrame: "94abb6 789baa", machineSide: "6c8998 405e70 52778a 49697c 627887",
  machineOutline: "304958 ad8054", machineBed: "edc990 ffcd84", machineSpindle: "f3a746", machineAxis: "008488",
});
registerPaints(iconPaints, {
  background: "fff",
  iconTop: "dbeaf3 e4e8ea d5dedf e1e6e8 dce8ed e0edf3 d5e6e9 d2e7ed d0e7e8 edf7f6 d2e4ea",
  iconFront: "9eb3d1 ced3d5 abbabf cad2d5 c6d1d5 adc8d2 b9ccd5 adcad4 aed0d4 b9c9cd c4dbe3",
  iconSide: "7998be aebec3 8fa2a8 aebbc0 94abb6 8bb1bf 789baa 6c8998 6392a6 627887 52778a 82a8b8",
  iconOutline: "486679 65727b 62727c 60727d 536571 62717b 456579 49697c 81909b 71878a 304958 405e70 87969e",
  iconHighlight: "82c5df c6e7fa c0d8cc d1eadc a9cdb9 d0e3d6 cfe4dc b0d1bf 81b49a 78ad91 a7cbb7",
  iconShade: "65c78c 73bd96 80ae97 86b79d 89b49f",
  iconSketchFill: "c5ddf0 dceaf2 e5eef4",
  navigatorAxisX: "a4555d", navigatorAxisY: "557b62",
  iconEdge: "207eb7 315c8d 487561 416653 59796d 416c56 218578 008488 267283 128575 1c7586 259182 16a34a",
  iconHandle: "efbb8c efb562 ffb24c fcb557 ffc76c e28c78 d78a42 dcb58c f3a746 eab16d ffcd84 edc990 ffdb83 ffa849 eeaa48",
  iconHandleEdge: "984b3c b94a38 c59878 cf7025 d87124 815a36 784b2d d55e00 ad8054 996422 e4572e ae7737 895623 c05524",
  iconSketch: "6588a3", iconMesh: "92bbcf a2c3dd b3c9e5 9caed8 9ebfcc 81a6b6 94b7c7 91b2c5",
  iconFacet: "e1e9ee c6d9f0 d2dcf5 cfdee3 cee0e6",
  iconMeshEdge: "719eb8 95acba 394977", text: "39434b",
});
registerPaints(illustrationPaints, {
  popup: "fff ffffff f2f6f7 f1f6fa",
  artTop: "d0e9e6 e1e9ed d5dedf edf3f4 edf1f3 eaf1f2 e6f4f3 e5f1ef e3eefb dfe6e9 dceaf2 dce3e4 dbe4e7",
  artFront: "a9cbd2 ced3d5 c5d3d9 d5e0e3 b3c5d0 afd2d8 b2bec1",
  artSide: "6a9eae aebec3 a5b8c2 91a1a5 9aadb5 699dad 90b8c5 8bbabf 83b5bc 7daaa3 6392a6",
  artOutline: "234b58 65727b 667982 526879 566b73 526672 415970 405c65 39434b 37434b 345865 335b68 284c59 274b56 225b5b",
  artHighlight: "b9dac6 c0d8cc d5e9dd b9d8c6 91bea5 c5e1cf d6eddb bce0c9 abd8be 95baa5 87b69a",
  artEdge: "487561 417660 628273 24716d 699781 65967c 648876 528364 4d6f62 478366 477565 477560 447460 44735c 42775c 406e58 1565c0 6588a3 5589b7",
  artArrow: "a64a20 70858c 815a36 eab16d ac555f 81512c dcb58c db9149 b1595e 926439 8c6239 81939b 81909b 788b94",
});

export function bindRibbonPaints(root: HTMLElement) {
  for (const element of root.querySelectorAll<SVGElement>("svg, svg [fill], svg [stroke]")) {
    for (const attribute of ["fill", "stroke"] as const) {
      let key = iconPaints[element.getAttribute(attribute)?.toLowerCase() ?? ""];
      if (!key) continue;
      // Construction SVGs share the sketch palette in their standalone files.
      if (element.closest("[data-construction]")) {
        if (key === "iconSketch") key = "iconEdge";
        if (key === "iconSketchFill") key = "iconHighlight";
      }
      element.classList.add("ribbon-" + attribute);
      element.style.setProperty("--icon-" + attribute, "var(" + ribbonProperty(key) + ")");
    }
  }
}

export function ribbonImage(svg: string, kind: "icon" | "mesh" | "axes" | "illustration" | "camera" | "machine") {
  const colors = editorTheme.ribbonColors;
  const paints = kind === "illustration" ? illustrationPaints :
    kind === "machine" ? machinePaints : kind === "camera" ? cameraPaints : iconPaints;
  const themed = svg.replace(/(fill|stroke|stop-color)="(#[a-f0-9]{3,6}|currentColor)"/gi, (original, attr, value) => {
    const color = value.toLowerCase();
    let key = paints[color];
    if (kind === "axes" && color === "#6588a3") key = "navigatorAxisZ";
    if (kind === "mesh" && color === "#456579") key = "iconMeshEdge";
    if (kind === "mesh" && color === "#d2e4ea") key = "iconFacet";
    if (kind === "mesh" && color === "#adc8d2") key = "iconMesh";
    if (color === "currentcolor") key = "text";
    return key ? attr + '="' + colors[key] + '"' : original;
  });
  return "data:image/svg+xml," + encodeURIComponent(themed);
}
