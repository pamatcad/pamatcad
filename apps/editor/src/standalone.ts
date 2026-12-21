import { unzipSync, strFromU8 } from "fflate";

declare global {
  interface Window {
    pamatcadAssets?: {urls: Record<string, string>; worker: string; module: Blob; wasm: Blob};
  }
}

// The payload is the same ZIP as a hosted export. Only the bootstrap runs
// before the browser has access to the viewer's own code and resources.
function openArchive() {
  const encoded = document.getElementById("pamatcad-archive")!.textContent!;
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const files = unzipSync(bytes, {filter: file => !file.name.startsWith("licenses/")});
  const urls: Record<string, string> = {};
  const blob = (name: string, type: string) => new Blob([files[name] as Uint8Array<ArrayBuffer>], {type});
  const worker = Object.keys(files).find(name => name.startsWith("assets/wasm.worker-"));
  if (!worker) throw new Error("Missing CAD worker");
  for (const name of ["viewer.js", "viewer.css", "config.json", "revision.txt", "model.pamatcad", "preview.bin"]) {
    const type = name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "application/octet-stream";
    urls[name] = URL.createObjectURL(blob(name, type));
  }
  const page = new DOMParser().parseFromString(strFromU8(files["index.html"]), "text/html");
  for (const tag of page.querySelectorAll("script[src], link[href]")) {
    const attribute = tag.localName === "script" ? "src" : "href";
    const name = tag.getAttribute(attribute)!.replace(/^\.\//, "");
    if (urls[name]) tag.setAttribute(attribute, urls[name]);
  }
  // Load the author's document as a page so custom scripts run in their original order.
  document.open();
  window.pamatcadAssets = {
    urls, worker: URL.createObjectURL(blob(worker, "text/javascript")),
    module: blob("wasm/pamatcad.mjs", "text/javascript"), wasm: blob("wasm/pamatcad.wasm", "application/wasm"),
  };
  document.write("<!doctype html>" + page.documentElement.outerHTML);
  document.close();
}

try {
  if (!document.getElementById("browser-unsupported")) openArchive();
} catch (error) {
  document.body.textContent = "Could not open this standalone PamatCAD page. " + String(error);
}
