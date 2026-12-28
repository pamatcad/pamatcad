import publicPem from "./notice-public.pem?raw";
import "./notices.css";

declare const __PAMATCAD_VERSION__: string;

type NativePlatform = [os: string, arch: string, format: string | null];
type Translation = { title: string; message: string; button?: string };
type Notice = {
  id: string;
  severity: keyof typeof priority;
  platforms: "*" | string[];
  min: string;
  max: string;
  expires?: string;
  action?: keyof typeof actions;
  translations: Record<string, Translation>;
};

const priority = { critical: 0, warning: 1, info: 2 };
const actions = {
  "github-releases": "https://github.com/pamatcad/pamatcad/releases",
  website: "https://pamatcad.com/",
  security: "https://github.com/pamatcad/pamatcad/security/advisories",
};

export function noticePlatforms(native?: NativePlatform, origin = location.origin) {
  if (!native) return new Set(["web", origin === "https://editor.pamatcad.com" ? "wasm" : "wasm-standalone"]);
  const [os, target, format] = native;
  const arch = target === "x86_64" ? "x64" : target === "aarch64" ? "arm64" : undefined;
  const ids = new Set(["desktop", os]);
  if (arch) ids.add(os + "-" + arch);
  if (os === "linux" && format && ["deb", "rpm", "tar"].includes(format)) {
    ids.add("linux-" + format);
    if (arch) ids.add("linux-" + arch + "-" + format);
  }
  return ids;
}

// Same SemVer precedence as the publisher, including prereleases and ignoring build metadata.
function version(value: string) {
  const match = typeof value === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  if (!match || match[4]?.split(".").some(part => /^0\d+$/.test(part))) throw Error("Invalid notice version");
  return [...match.slice(1, 4), ...(match[4]?.split(".") ?? [])];
}

function compareVersions(a: string[], b: string[]) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    const an = /^\d+$/.test(a[i]), bn = /^\d+$/.test(b[i]);
    if (an !== bn) return an ? -1 : 1;
    if (an && a[i].length !== b[i].length) return a[i].length - b[i].length;
    return a[i] < b[i] ? -1 : 1;
  }
  return a.length === 3 || b.length === 3 ? b.length - a.length : a.length - b.length;
}

export function selectNotices(messages: Notice[], platforms: Set<string>, dismissed: string[],
  build = __PAMATCAD_VERSION__, languages = navigator.languages, now = Date.now()) {
  const current = version(build);
  const preferred = languages.flatMap(locale => {
    const tag = locale.toLowerCase();
    return [tag, tag.split("-")[0]];
  });
  preferred.push("en-gb");
  return messages.flatMap(notice => {
    const { id, severity, min, max, expires, action, translations, platforms: targets } = notice;
    if (typeof id !== "string" || !id.trim() || !Object.hasOwn(priority, severity) ||
        (action !== undefined && !Object.hasOwn(actions, action)) ||
        (severity !== "critical" && dismissed.includes(id)) ||
        (targets !== "*" && !(Array.isArray(targets) && targets.some(p => platforms.has(p)))) ||
        (expires !== undefined && !(Date.parse(expires) > now)) ||
        (min !== "*" && compareVersions(current, version(min)) < 0) ||
        (max !== "*" && compareVersions(current, version(max)) > 0)) return [];
    const locales = Object.keys(translations);
    const locale = preferred.map(tag => locales.find(key => key.toLowerCase() === tag)).find(Boolean);
    if (!locale) return [];
    const text = translations[locale];
    if (typeof text.title !== "string" || !text.title.trim() || typeof text.message !== "string" ||
        !text.message.trim() || (action && (typeof text.button !== "string" || !text.button.trim()))) return [];
    return [{ id, severity, locale, text, action }];
  }).sort((a, b) => priority[a.severity] - priority[b.severity]);
}

type State = { attempted: number; revision: number; dismissed: string[] };

// A read/write transaction serializes attempts from simultaneous launches or tabs.
function updateState<T>(update: (state: State) => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("pamatcad-notices", 1);
    let blocked = false;
    open.onupgradeneeded = () => open.result.createObjectStore("state");
    open.onerror = () => reject(open.error);
    open.onblocked = () => { blocked = true; reject(); };
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) { db.close(); return; }
      const tx = db.transaction("state", "readwrite");
      db.close();
      const store = tx.objectStore("state");
      const request = store.get("editor");
      let result: T;
      request.onsuccess = () => {
        try {
          const state: State = request.result ?? { attempted: 0, revision: 0, dismissed: [] };
          result = update(state);
          store.put(state, "editor");
        } catch { tx.abort(); }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject();
    };
  });
}

async function download(file: string, limit: number, signal: AbortSignal) {
  const response = await fetch("https://notices.pamatcad.com/" + file, {
    signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
  });
  if (!response.ok || !response.body) throw Error("Notice unavailable");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(limit);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return bytes.subarray(0, length);
    if (length + value.length > limit) throw Error("Oversized notice");
    bytes.set(value, length);
    length += value.length;
  }
}

async function signedFeed() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const [{ ml_dsa65 }, bytes, signature] = await Promise.all([
      import("@noble/post-quantum/ml-dsa.js"),
      download("messages.json", 65536, controller.signal),
      download("messages.json.sig", 3309, controller.signal),
    ]);
    // The pinned SPKI ends with the raw ML-DSA-65 public key.
    const der = Uint8Array.from(atob(publicPem.split("-----")[2]), c => c.charCodeAt(0));
    const key = der.subarray(-ml_dsa65.lengths.publicKey!);
    if (!ml_dsa65.verify(signature, bytes, key)) return;
    const feed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (feed.schema !== 1 || !Number.isSafeInteger(feed.revision) || feed.revision < 1 ||
        !Array.isArray(feed.messages)) return;
    return feed as { revision: number; messages: Notice[] };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function dismiss(ids: string[]) {
  if (ids.length) void updateState(state => {
    state.dismissed = [...new Set([...state.dismissed, ...ids])];
  }).catch(() => {});
}

function showNotices(notices: ReturnType<typeof selectNotices>) {
  const dialog = document.createElement("dialog");
  dialog.className = "confirmation release-notices";
  dialog.setAttribute("aria-label", "PamatCAD notices");
  const choices = new Map<string, HTMLInputElement>();
  for (const { id, severity, text, action, locale } of notices) {
    const section = document.createElement("section");
    section.className = severity;
    section.innerHTML = "<strong></strong><h2 dir='auto'></h2><p dir='auto'></p>";
    section.querySelector("strong")!.textContent = severity;
    const title = section.querySelector("h2")!, message = section.querySelector("p")!;
    title.lang = message.lang = locale;
    title.textContent = text.title;
    message.textContent = text.message;
    if (action) {
      const link = document.createElement("a");
      link.textContent = text.button!;
      link.lang = locale;
      link.href = actions[action];
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      if (import.meta.env.MODE === "desktop") link.onclick = event => {
        event.preventDefault();
        void import("@tauri-apps/api/core").then(({ invoke }) =>
          invoke("open_project", { url: actions[action] })).catch(() => {});
      };
      section.append(link);
    }
    if (severity === "warning") {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      label.append(checkbox, "Don't show this message again");
      choices.set(id, checkbox);
      section.append(label);
    }
    dialog.append(section);
  }
  dialog.insertAdjacentHTML("beforeend", '<form method="dialog" class="actions"><button autofocus>Close</button></form>');
  dialog.onkeydown = dialog.onkeyup = event => event.stopPropagation();
  dialog.onclose = () => {
    dismiss([...choices].filter(([, box]) => box.checked).map(([id]) => id));
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
  dismiss(notices.filter(n => n.severity === "info").map(n => n.id));
}

export async function checkNotices(ready: Promise<void>) {
  let platforms;
  if (import.meta.env.MODE === "desktop") {
    const { invoke } = await import("@tauri-apps/api/core");
    const native = await invoke<NativePlatform | null>("notice_platform");
    if (!native) return;
    platforms = noticePlatforms(native);
  } else {
    platforms = noticePlatforms();
    if (platforms.has("wasm-standalone") &&
        document.querySelector('meta[name="pamatcad-notices"][content="off"]')) return;
  }
  const state = await updateState(state => {
    const now = Date.now();
    if (state.attempted && now - state.attempted < 86400000) return;
    state.attempted = now;
    return state;
  });
  if (!state) return;
  const feed = await signedFeed();
  if (!feed || feed.revision < state.revision) return;
  const notices = selectNotices(feed.messages, platforms, state.dismissed);
  if (feed.revision > state.revision) await updateState(current => {
    current.revision = Math.max(current.revision, feed.revision);
  });
  if (!notices.length) return;
  // Even a stalled geometry engine should not prevent delivery of a recovery notice.
  await Promise.race([ready, new Promise(resolve => setTimeout(resolve, 5000))]);
  const open = document.querySelector("dialog[open]");
  if (open) await new Promise(resolve => open.addEventListener("close", resolve, { once: true }));
  showNotices(notices);
}
