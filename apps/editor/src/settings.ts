import type { SceneUnits } from "@pamatcad/sdk";
import "./settings.css";

type DefaultUnits = Required<SceneUnits>;

const storageKey = "pamatcad.settings.defaultUnits";
const defaults: DefaultUnits = { length: "mm", angle: "deg", weight: "g" };
const choices = {
  length: { mm: "Millimeters (mm)", m: "Meters (m)", in: "Inches (in)", ft: "Feet (ft)" },
  angle: { deg: "Degrees (°)", rad: "Radians (rad)" },
  weight: { g: "Grams (g)", kg: "Kilograms (kg)", lb: "Pounds (lb)" },
};

function validUnits(candidate: Partial<DefaultUnits> | null): DefaultUnits {
  const { length, angle, weight } = candidate ?? {};
  return {
    length: typeof length === "string" && Object.hasOwn(choices.length, length) ? length : defaults.length,
    angle: typeof angle === "string" && Object.hasOwn(choices.angle, angle) ? angle : defaults.angle,
    weight: typeof weight === "string" && Object.hasOwn(choices.weight, weight) ? weight : defaults.weight,
  };
}

export function readDefaultUnits(): DefaultUnits {
  try {
    return validUnits(JSON.parse(localStorage.getItem(storageKey) ?? "null"));
  } catch {
    return { ...defaults };
  }
}

export function initSettings() {
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog";
  dialog.setAttribute("aria-labelledby", "settings-title");
  dialog.innerHTML = `
    <h2 id="settings-title">Settings</h2>
    <form>
      <div class="settings-layout">
        <nav aria-label="Settings categories">
          <details open>
            <summary>General</summary>
            <button type="button" class="settings-page" aria-current="page" autofocus>Units</button>
          </details>
        </nav>
        <section aria-labelledby="settings-units-title">
          <h3 id="settings-units-title">Units</h3>
          <fieldset>
            <legend>Default units</legend>
            <label>Length <select name="length"></select></label>
            <label>Angle <select name="angle"></select></label>
            <label>Weight <select name="weight"></select></label>
          </fieldset>
        </section>
      </div>
      <footer>
        <p class="settings-error" role="alert" hidden></p>
        <button type="button" class="settings-cancel">Cancel</button>
        <button type="submit" class="settings-save">Save</button>
      </footer>
    </form>`;
  const form = dialog.querySelector("form")!;
  const fields = {
    length: form.querySelector<HTMLSelectElement>('[name="length"]')!,
    angle: form.querySelector<HTMLSelectElement>('[name="angle"]')!,
    weight: form.querySelector<HTMLSelectElement>('[name="weight"]')!,
  };
  const keys = ["length", "angle", "weight"] as const;
  for (const key of keys) {
    for (const [value, label] of Object.entries(choices[key])) {
      fields[key].add(new Option(label, value));
    }
  }
  const error = form.querySelector<HTMLParagraphElement>(".settings-error")!;
  form.querySelector<HTMLButtonElement>(".settings-page")!.onclick = () => fields.length.focus();
  form.querySelector<HTMLButtonElement>(".settings-cancel")!.onclick = () => dialog.close();
  form.onsubmit = event => {
    event.preventDefault();
    const units = validUnits({
      length: fields.length.value as DefaultUnits["length"],
      angle: fields.angle.value as DefaultUnits["angle"],
      weight: fields.weight.value as DefaultUnits["weight"],
    });
    try {
      localStorage.setItem(storageKey, JSON.stringify(units));
      dialog.close();
    } catch {
      error.textContent = "Could not save settings.";
      error.hidden = false;
    }
  };
  document.body.append(dialog);
  return () => {
    if (dialog.open) return;
    const units = readDefaultUnits();
    for (const key of keys) fields[key].value = units[key];
    dialog.querySelector("details")!.open = true;
    error.hidden = true;
    dialog.showModal();
  };
}
