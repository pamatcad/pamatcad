/** Keep focus on the safe choice. Escape and dismiss never authorize an action. */
export function confirmAction(message: string, action: string, title: string) {
  return new Promise<boolean>(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "confirmation";
    dialog.setAttribute("aria-label", title);
    dialog.innerHTML = '<h2></h2><p></p><form method="dialog" class="actions"><button value="cancel" autofocus>Cancel</button><button class="destructive" value="confirm"></button></form>';
    dialog.querySelector("h2")!.textContent = title;
    dialog.querySelector("p")!.textContent = message;
    dialog.querySelector(".destructive")!.textContent = action;
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === "confirm");
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
