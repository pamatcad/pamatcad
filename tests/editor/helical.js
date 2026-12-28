async function testHelicalNative() {
  const find = (id) => document.getElementById(id);
  async function wait(check) {
    const limit = Date.now() + 45000;
    while (!check()) {
      if (Date.now() > limit) throw Error(find("h-error")?.textContent || find("status").textContent);
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }
  async function apply() {
    await wait(() => find("h-pitch") && !find("apply").disabled && find("progress").hidden);
    find("apply").click();
    await wait(() => find("tool-panel").hidden && find("progress").hidden);
  }
  await wait(() => find("helix") && !find("helix").disabled);
  find("helix").click();
  await wait(() => find("h-height"));
  find("h-height").value = "4 mm";
  find("h-height").dispatchEvent(new Event("input", { bubbles: true }));
  await apply();
  find("coil").click();
  await wait(() => find("h-height"));
  if (matchMedia("(forced-colors: none)").matches) {
    const path = find("h-trajectory");
    if (path.offsetHeight !== find("h-wire").offsetHeight || getComputedStyle(path).backgroundImage === "none")
      throw Error("Coil dropdowns should match the input height and show a chevron");
  }
  find("h-height").value = "4 mm";
  find("h-height").dispatchEvent(new Event("input", { bubbles: true }));
  await apply();
  find("thread").click();
  await wait(() => find("h-family")?.options.length > 10);
  if (!find("apply").disabled) throw Error("Thread requires a cylindrical or conical face");
  find("cancel").click();
  await wait(() => find("tool-panel").hidden && find("progress").hidden);
  return "Helix, Coil and Thread";
}
