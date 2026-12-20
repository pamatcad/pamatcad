import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

function request(action: "remind" | "check" | "install" | "never") {
  return invoke<string | null>("cli_install", { action });
}

export async function initCliInstall() {
  let open = false;
  async function show(reminder: boolean) {
    if (open) return;
    open = true;
    const dialog = document.createElement("dialog");
    dialog.className = "confirmation cli-install";
    dialog.setAttribute("aria-labelledby", "cli-install-title");
    dialog.innerHTML = `
      <h2 id="cli-install-title">Install command line tools</h2>
      <p role="status"></p>
      <label>Alternatively, run this command in your terminal to add the link
        <textarea readonly rows="3" spellcheck="false"></textarea>
      </label>
      <div class="actions">
        <button data-never>Don't remind me</button>
        <button data-close autofocus>Remind me later</button>
        <button data-install>Install</button>
      </div>`;
    const status = dialog.querySelector("p")!;
    const alternative = dialog.querySelector("label")!;
    const command = dialog.querySelector("textarea")!;
    const never = dialog.querySelector<HTMLButtonElement>("[data-never]")!;
    const close = dialog.querySelector<HTMLButtonElement>("[data-close]")!;
    const install = dialog.querySelector<HTMLButtonElement>("[data-install]")!;
    const finish = (text: string) => {
      status.textContent = text;
      alternative.hidden = never.hidden = install.hidden = true;
      close.textContent = "Close";
      close.focus();
    };
    try {
      const manual = await request(reminder ? "remind" : "check");
      if (!manual && reminder) { open = false; return; }
      if (!manual) {
        finish("The pamatcad command is already installed.");
      } else {
        status.textContent = "Make pamatcad available from any directory by linking it in /usr/local/bin? Keep the application in a permanent location.";
        command.value = manual;
        command.onclick = () => command.select();
        never.hidden = !reminder;
        if (!reminder) close.textContent = "Cancel";
      }
    } catch (error) {
      if (reminder) { open = false; return; }
      finish(String(error));
    }
    const submit = async (action: "never" | "install") => {
      install.disabled = never.disabled = close.disabled = true;
      try {
        const message = await request(action);
        if (action === "never") dialog.close();
        else finish(message!);
      } catch (error) {
        status.textContent = String(error);
        close.textContent = "Close";
        if (action === "install") install.textContent = "Try again";
      } finally {
        install.disabled = never.disabled = close.disabled = false;
        close.focus();
      }
    };
    never.onclick = () => void submit("never");
    install.onclick = () => void submit("install");
    close.onclick = () => dialog.close();
    dialog.onkeydown = event => event.stopPropagation();
    dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };
    dialog.onclose = () => { dialog.remove(); open = false; };
    document.body.append(dialog);
    dialog.showModal();
  }
  const unlisten = await listen("install-cli", () => void show(false));
  window.addEventListener("pagehide", unlisten, { once: true });
  await show(true);
}
