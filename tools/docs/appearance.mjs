import { readFileSync } from "node:fs";
import { lightTheme, darkTheme, themeVariables } from "../../apps/editor/src/theme.ts";

const variables = theme => themeVariables(theme).map(([name, value]) => `  ${name}: ${value};`).join("\n");

// Generate the offline stylesheet from the same semantic tokens as the editor.
export const themeCss = `:root {\n  color-scheme: light;\n${variables(lightTheme)}\n  --art-background: ${lightTheme.colors.fieldBackground};\n}\n` +
  `@media (prefers-color-scheme: dark) {\n:root {\n  color-scheme: dark;\n${variables(darkTheme)}\n}\n}\n` +
  readFileSync(new URL("./theme.css", import.meta.url), "utf8");

export const referenceNotice = '<div class="reference-notice" role="note"><strong>Auto-generated reference</strong>' +
  '<span>This documentation is generated automatically and is provided for reference only. For human-written documentation, visit <a href="https://pamatcad.com/">pamatcad.com</a>.</span></div>';
