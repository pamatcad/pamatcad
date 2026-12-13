import type { Plugin } from "vite";
import { darkTheme, lightTheme, themeVariables } from "./src/theme";

// The first HTML paint uses the same tokens as EditorTheme.apply(), before any
// JavaScript or geometry runtime has loaded.
export function startupTheme(): Plugin {
  return {
    name: "pamatcad-startup-theme",
    transformIndexHtml() {
      const declarations = (theme: typeof lightTheme) => themeVariables(theme).map(([name, value]) => `${name}:${value}`).join(";");
      return [{
        tag: "style",
        attrs: { id: "startup-theme" },
        children: `:root{${declarations(lightTheme)}}@media(prefers-color-scheme:dark){:root{${declarations(darkTheme)}}}`,
        injectTo: "head-prepend",
      }];
    },
  };
}
