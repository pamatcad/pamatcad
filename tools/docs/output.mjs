import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, posix, relative, resolve, sep } from "node:path";
import { referenceNotice } from "./appearance.mjs";

// Limit repository links to project content, not local configuration or build artifacts.
export function repositoryReference(root, target) {
  if (!target.startsWith(root + sep) || !existsSync(target) || realpathSync(target) !== resolve(realpathSync(root), relative(root, target))) return false;
  const parts = relative(root, target).split(sep);
  if (parts.length === 1) return ["README.md", "THIRD_PARTY_NOTICES.md", "LICENSE", "NOTICE", "Cargo.lock", "package-lock.json"].includes(parts[0]);
  return ["doc", "src", "native", "sdk", "apps", "tools", ".github"].includes(parts[0]) &&
    !parts.slice(1).some(part => part.startsWith(".") || ["node_modules", "target", "dist", "gen"].includes(part));
}

export function headingId(text, used) {
  const base = text.toLowerCase().trim().replace(/[^\p{L}\p{N}_ -]/gu, "").replace(/\s+/g, "-") || "section";
  let id = base;
  for (let i = 2; used.has(id); i++) id = base + "-" + i;
  used.add(id);
  return id;
}

// Copy explicitly linked repository assets into the offline documentation.
export function copySource(root, target, files) {
  if (!repositoryReference(root, target)) return;
  const path = "assets/source/" + relative(root, target).split(sep).map(encodeURIComponent).join("/");
  const stat = statSync(target);
  if (stat.isFile()) {
    files.set(path, readFileSync(target));
    return path;
  }
  if (!stat.isDirectory()) return;
  const index = path + "/index.html";
  if (files.has(index)) return index;
  // Directory references in the notices (patches, icons) also work offline.
  files.set(index, "");
  const escape = s => s.replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[c]);
  const links = readdirSync(target, { withFileTypes: true }).filter(entry => entry.isFile() || entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name)).map(entry => {
    const child = copySource(root, resolve(target, entry.name), files);
    return child ? '<li><a href="' + escape(posix.relative(path, child)) + '">' + escape(entry.name) + '</a></li>' : "";
  }).join("");
  files.set(index, '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escape(relative(root, target)) + '</title><link rel="stylesheet" href="' + posix.relative(path, "theme.css") + '"><body><main class="source-index">' + referenceNotice + '<h1>' + escape(relative(root, target)) + '</h1><ul>' + links + '</ul></main></body></html>');
  return index;
}

// Both sites are standalone directories. Check their complete link graphs before writing.
export function publish(directory, files) {
  const anchors = new Map();
  for (const [file, body] of files) {
    if (!file.endsWith(".html")) continue;
    const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
    if (new Set(ids).size !== ids.length) throw new Error(file + ": duplicate HTML id");
    anchors.set(file, new Set(ids));
  }
  for (const [file] of anchors) {
    for (const [, href] of files.get(file).matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (/^https?:\/\/|^mailto:/i.test(href)) continue;
      const [path, fragment] = href.split("#");
      const target = path ? posix.join(posix.dirname(file), path) : file;
      if (!files.has(target) || (fragment && !anchors.get(target)?.has(fragment))) {
        throw new Error(file + ": broken link " + href);
      }
    }
  }
  const manifest = resolve(directory, ".generated.json");
  const previous = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : [];
  for (const [file, body] of files) {
    const path = resolve(directory, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }
  for (const file of previous) {
    if (typeof file !== "string" || file.split("/").some(part => !/^[\w.%-]+$/.test(part) || part === ".." || part === ".")) continue;
    if (!files.has(file) && existsSync(resolve(directory, file))) unlinkSync(resolve(directory, file));
  }
  writeFileSync(manifest, JSON.stringify([...files.keys()]) + "\n");
}
