// Inlined as a classic script so even browsers that cannot parse the application
// modules can explain the problem. The standalone loader already checked its page.
(function () {
  if (window.pamatcadAssets) return;
  var missing = [];
  var editor = !!document.getElementById("loading-screen");
  var modules = "noModule" in document.createElement("script");
  if (!modules) missing.push("JavaScript modules");
  if (!window.Promise || !Promise.allSettled || !window.fetch || !window.BigInt ||
      !window.TextEncoder || !window.TextDecoder || !Array.prototype.at ||
      (editor && (!Array.prototype.findLast || !window.structuredClone))) {
    missing.push("Modern JavaScript features");
  }
  if (!window.ResizeObserver) missing.push("ResizeObserver");
  if (!document.createElement("dialog").showModal) missing.push("Dialog support");

  var wasm = false;
  try {
    // The header and version alone form a valid empty WebAssembly module.
    wasm = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  } catch (error) {}
  if (!wasm) missing.push("WebAssembly");

  if (!window.Worker) {
    missing.push("Web Workers");
  } else if (modules && !document.body.hasAttribute("data-standalone")) {
    // The single-file viewer uses a classic worker. Hosted pages use modules.
    // Older implementations silently ignore the module option.
    var moduleWorker = false;
    var url;
    try {
      url = URL.createObjectURL(new Blob([""], { type: "text/javascript" }));
      var worker = new Worker(url, { get type() { moduleWorker = true; return "module"; } });
      worker.terminate();
    } catch (error) {
      // A host can forbid blob workers but allow the regular same-origin worker.
      if (error.name !== "SecurityError") moduleWorker = false;
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
    if (!moduleWorker) missing.push("Module workers");
  }

  var gl;
  try { gl = document.createElement("canvas").getContext("webgl2"); } catch (error) {}
  if (!gl) missing.push("WebGL 2");
  else {
    var release = gl.getExtension("WEBGL_lose_context");
    if (release) release.loseContext();
  }
  if (!missing.length) return;

  // Keep the explanation usable without the editor stylesheet or its JS bundle.
  var body = document.body;
  body.removeAttribute("data-loading");
  body.style.cssText = "display:block;min-width:0;min-height:0;height:auto;margin:0;overflow:auto";
  for (var i = 0; i < body.children.length; i++) body.children[i].style.display = "none";
  var panel = document.createElement("section");
  panel.id = "browser-unsupported";
  panel.setAttribute("role", "alert");
  panel.style.cssText = "max-width:30em;margin:10vh auto;padding:24px;font:16px/1.5 system-ui,sans-serif";
  panel.innerHTML = "<h1>Your browser cannot run PamatCAD</h1>" +
    "<p>These required features are unavailable.</p><ul><li>" + missing.join("</li><li>") + "</li></ul>" +
    "<p>Update your browser or try another browser." +
    (gl ? "" : " For WebGL 2, check that hardware acceleration is enabled and restart your browser.") +
    "</p><button type=\"button\" style=\"font:inherit;padding:6px 16px;border:1px solid currentColor;border-radius:4px\">Try again</button>";
  body.appendChild(panel);
  var retry = panel.getElementsByTagName("button")[0];
  retry.onclick = function () { window.location.reload(); };
  retry.focus();
}());
