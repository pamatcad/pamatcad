import { globSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
import { readModel, escape, variantKeys } from "./model.mjs";
import { copySource, headingId, publish, repositoryReference } from "../../tools/docs/output.mjs";
import { referenceNotice, themeCss } from "../../tools/docs/appearance.mjs";
import { isSpecDetailLink, readSpec, readVariants } from "../../tools/docs/spec.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const docs = resolve(root, "doc");
const source = resolve(docs, "api");
const out = resolve(root, "build/api-docs");
const model = readModel(resolve(root, "sdk/javascript/dist"));
const groups = { guide: "Guides", command: "Commands", class: "Classes", type: "Types", function: "Supporting declarations" };
const bySource = new Map();
const fullSpecs = new Map();
const languages = new Map([["javascript", "JavaScript"]]);
const files = new Map();

for (const file of globSync("**/spec.md", { cwd: source }).sort()) {
  const [kind, ...parts] = file.split(sep).slice(0, -1);
  if (!Object.hasOwn(groups, kind) || kind === "guide" || !parts.length) throw new Error("Unknown API spec path: " + file);
  const name = parts.join(".");
  const page = model.byId.get(kind + "/" + name) ?? model.add(kind, name);
  page.spec = resolve(source, file);
  const { sections, title } = readSpec(page.spec);
  page.sections = sections;
  page.title = title;
  if (sections.has("Variants")) readVariants(page.spec, sections.get("Variants"), variantKeys(page.node));
  bySource.set(page.spec, page);
  if (kind === "command" && !page.input) {
    page.commands = model.pages.filter(p => p.kind === "command" && p.input && p.name.startsWith(name + "."));
    if (!page.commands.length) throw new Error(file + ": command missing from the core protocol: " + name);
    for (const command of page.commands) command.uses.add(page);
  }
}
function addGuide(sourceFile, path, language, fullSpec = false) {
  const tokens = marked.lexer(readFileSync(sourceFile, "utf8"));
  const heading = tokens.find(t => t.type === "heading" && t.depth === 1);
  const operation = sourceFile.endsWith(sep + "user-parameters.md") && bySource.get(resolve(dirname(sourceFile), "spec.md"));
  const title = fullSpec ? bySource.get(sourceFile).title + " — specification" :
    heading?.text ?? (operation ? operation.title + " parameters" : undefined);
  if (!title) throw new Error(sourceFile + ": guide needs a # title");
  const segments = path.split("/");
  if (language) segments.unshift(language);
  const page = model.add("guide", title, relative(root, sourceFile).split(sep).join("/") + (fullSpec ? "#specification" : ""));
  // Keep nested guide paths in one portable filename, including spaces and Unicode.
  const key = segments.map(part =>
    part.replace(/[^a-zA-Z0-9-]/gu, ch => "_" + ch.codePointAt(0).toString(16) + "_")).join(".");
  page.file = (language ? "guide-" : "doc-") + key + ".html";
  page.spec = sourceFile;
  page.language = language;
  page.guidePath = path;
  page.tokens = tokens;
  (fullSpec ? fullSpecs : bySource).set(sourceFile, page);
  return page;
}
const sdk = resolve(root, "sdk");
for (const file of globSync("*/docs/**/*.md", { cwd: sdk }).sort()) {
  const [language, , ...parts] = file.split(sep);
  addGuide(resolve(sdk, file), parts.join("/").slice(0, -3), language);
  if (!languages.has(language)) languages.set(language, language[0].toUpperCase() + language.slice(1));
}

function prose(page, tokens) {
  if (!tokens) return "";
  marked.walkTokens(tokens, t => {
    if (t.type !== "link" || /^https?:\/\/|^mailto:/i.test(t.href)) return;
    const [file, fragment] = t.href.split("#");
    const target = file ? resolve(dirname(page.spec), decodeURIComponent(file)) : page.spec;
    let to = bySource.get(target);
    if (to?.kind === "command" && isSpecDetailLink(target, fragment)) {
      to = fullSpecs.get(target) ?? addGuide(target, relative(docs, target).split(sep).join("/").slice(0, -3) + "-full", undefined, true);
    }
    if (!to && target.endsWith(".md") && repositoryReference(root, target)) {
      const path = target.startsWith(docs + sep) ? relative(docs, target) : "repository/" + relative(root, target);
      to = addGuide(target, path.split(sep).join("/").slice(0, -3));
    }
    if (!to) {
      const asset = !fragment && copySource(root, target, files);
      if (!asset) throw new Error(page.spec + ": unresolved documentation link " + t.href);
      t.href = asset;
      return;
    }
    t.href = to.file + (fragment ? "#" + fragment : "");
    if (page !== to) to.uses.add(page);
  });
  const renderer = new marked.Renderer();
  renderer.html = t => escape(t.text);
  renderer.heading = function (t) {
    const id = headingId(t.text, page.headingIds);
    return '<h' + t.depth + ' id="' + escape(id) + '">' + this.parser.parseInline(t.tokens) + '</h' + t.depth + '>\n';
  };
  return marked.parser(tokens, { renderer });
}
function section(id, title, content) {
  return content ? '<section id="' + id + '"><h2>' + title + '</h2>' + content + '</section>' : "";
}
function codeBlocks(signatures) {
  return signatures.map(s => '<pre><code>' + s + '</code></pre>').join("");
}
for (const p of model.pages) {
  p.headingIds = new Set(["content", "language", "search", "entries", "empty", "used-by"]);
  if (p.kind !== "guide") {
    for (const id of ["short-description", "description", "variants", "topology", "signature", "parameters", "result", "definition", "commands"]) p.headingIds.add(id);
  }
  if (p.kind === "guide") {
    const label = p.language ? languages.get(p.language) + " guide" : "Guide";
    p.body = '<div class="guide"><div class="entry-kind">' + escape(label) + '</div>' + prose(p, p.tokens) + '</div>';
    continue;
  }
  const short = prose(p, p.sections?.get("Short Description"));
  const description = prose(p, p.sections?.get("Description"));
  const variants = prose(p, p.sections?.get("Variants"));
  const topology = prose(p, p.sections?.get("Topology"));
  const title = p.title ?? p.name;
  const category = p.kind === "function" || p.support ? "Supporting declaration" :
    { command: p.commands ? "Command group" : "Command", class: "Class", type: "Type" }[p.kind];
  const links = [];
  if (description) links.push(["description", "Description"]);
  if (variants) links.push(["variants", "Variants"]);
  if (topology) links.push(["topology", "Topology"]);
  if (p.input) links.push(["signature", "JavaScript"], ["parameters", "Parameters"], ["result", "Result"]);
  else if (p.commands) links.push(["commands", "Commands"]);
  else if (p.node) links.push(["definition", p.kind === "class" ? "Public members" : "Definition"]);
  const outline = links.length > 1 ? '<nav class="outline" aria-label="On this page">' + links.map(
    ([id, label]) => '<a href="#' + id + '">' + label + '</a>').join("") + '</nav>' : "";
  const heading = '<header class="entry-heading"><div class="entry-kind">' + category + '</div><h1>' +
    escape(title) + '</h1>' + (title !== p.name ? '<code class="entry-id">' + escape(p.name) + '</code>' : "") +
    (short ? '<div class="summary" id="short-description">' + short + '</div>' : "") + outline + '</header>';
  let reference = "";
  if (p.input) {
    reference += section("signature", "JavaScript", codeBlocks(model.binding(p)));
    reference += section("parameters", "Request parameters", '<code class="root-type">' + model.syntax(p, p.input) +
      '</code>' + model.parameterTree(p));
    reference += section("result", "Result", codeBlocks([model.syntax(p, p.output)]));
  } else if (p.commands) {
    reference += section("commands", "Commands", '<ul>' + p.commands.map(command =>
      '<li><a href="' + escape(command.file) + '">' + escape(command.name) + '</a></li>').join("") + '</ul>');
  } else if (p.node) {
    reference += section("definition", p.kind === "class" ? "Public members" : "Definition", model.declaration(p));
  }
  p.body = heading + section("description", "Description", description) + section("variants", "Variants", variants) + section("topology", "Topology", topology) + reference;
}
model.pages.sort((a, b) => Number(!!b.spec) - Number(!!a.spec) || a.name.localeCompare(b.name, "en"));

const navigation = (current) => Object.entries(groups).map(([kind, label]) => {
  const items = model.pages.filter(p => p.kind === kind).map(p =>
    '<li' + (p.language && p.language !== (current.language ?? "javascript") ? ' hidden' : '') +
    '><a href="' + escape(p.file) + '"' + (p === current ? ' aria-current="page"' : "") + '>' + escape(p.label) + '</a></li>');
  return items.length ? '<details open class="nav-group"><summary>' + label + '</summary><ul>' + items.join("") + '</ul></details>' : "";
}).join("");
const version = JSON.parse(readFileSync(resolve(root, "sdk/javascript/package.json"))).version;
function layout(p) {
  const used = [...p.uses].sort((a, b) => a.name.localeCompare(b.name, "en")).map(a =>
    '<a href="' + escape(a.file) + '">' + escape(a.label) + '</a>').join("");
  const options = [...languages].map(([id, label]) =>
    '<option value="' + escape(id) + '"' + (id === (p.language ?? "javascript") ? ' selected' : '') + '>' + escape(label) + '</option>').join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(p.name)} · PamatCAD SDK</title><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="reference.css">
<script defer src="search-index.js"></script><script defer src="search.js"></script></head>
<body><a class="skip" href="#content">Skip to reference</a>
<header class="mast"><a href="index.html" class="brand"><img src="logo-letters.svg" alt="PamatCAD" width="132" height="33"></a><span class="product">SDK reference</span>
<div class="preferences"><span class="version">v${escape(version)}</span><label>Language <select id="language" aria-label="SDK language">${options}</select></label></div></header>
<div class="workspace"><aside><div class="find"><label for="search">Search reference</label>
<div class="search-box"><input type="search" id="search" placeholder="Command, type, or field…" autocomplete="off" aria-controls="entries"><kbd>/</kbd></div></div>
<nav aria-label="API entries" id="entries">${navigation(p)}</nav><p id="empty" hidden role="status">No matching entries.</p></aside>
<main id="content"><article>${referenceNotice}${p.body}${section("used-by", "Referenced by", used ? '<div class="backlinks">' + used + '</div>' : "")}</article></main></div></body></html>\n`;
}
const landing = model.pages.find(p => p.spec && p.kind === "command") ?? model.pages[0];
for (const p of model.pages) files.set(p.file, layout(p));
files.set("index.html", files.get(landing.file));
for (const name of ["search.js", "reference.css"]) files.set(name, readFileSync(resolve(here, name), "utf8"));
files.set("theme.css", themeCss);
files.set("logo-letters.svg", readFileSync(resolve(docs, "media/logo-letters.svg")));
const search = model.pages.map(p => ({
  name: p.name, file: p.file, title: p.title ?? p.name,
  text: p.body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
  fields: p.fields, language: p.language, guidePath: p.guidePath,
}));
// A classic script keeps search available under file:// as well as HTTP.
files.set("search-index.js", "window.pamatcadReference = " + JSON.stringify(search) + ";\n");

publish(out, files);
console.log(`Built ${model.pages.length} entries in ${relative(root, out)}/index.html`);
