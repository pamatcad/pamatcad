import type { TimelineEntry, TimelineStatus, BranchInfo, TimelineAction, TimelineImpact, FeatureMetadata } from "@pamatcad/sdk";
import sketchIcon from "./icons/sketch.svg?raw";
import extrudeIcon from "../../../doc/api/command/solid/extrude/icon.svg?raw";
import branchIcon from "./icons/branch.svg?raw";
import revolveIcon from "./icons/revolve.svg?raw";
export const featureIcons = { sketch: sketchIcon, extrude: extrudeIcon, revolve: revolveIcon, branch: branchIcon };
export const branchLabels = { upToDate: "✓ Up to date", stale: "△ Needs recalculation", failed: "× Failed", needsRepair: "! Needs repair" };
type Actions = {
    seek(after: number): void;
    select(id: string): void;
    edit(id: string): void;
    activate(branch: string): Promise<unknown>;
    create(after: string | null, name: string): Promise<unknown>;
    recompute(branches?: string[]): Promise<unknown>;
    replay(after: string | null): Promise<unknown>;
    inspect(id: string, action: TimelineAction): Promise<TimelineImpact>;
    apply(id: string, action: TimelineAction, revision: string): Promise<unknown>;
    metadata(id: string, metadata: FeatureMetadata): Promise<unknown>;
    related(id?: string): void;
    clearRelated(): void;
};
export function initTimeline(actions: Actions) {
    const root = document.querySelector<HTMLElement>(".timeline")!;
    const list = document.querySelector<HTMLOListElement>("#features")!;
    const title = root.querySelector("h2")!;
    const toolbar = document.createElement("div");
    toolbar.className = "timeline-toolbar";
    const row = document.createElement("div");
    row.className = "timeline-main";
    const track = document.createElement("div");
    track.className = "timeline-track";
    const lanes = document.createElement("div");
    lanes.className = "timeline-lanes";
    const makeButton = (label: string, tooltip = label) => { const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.dataset.tooltip = tooltip; return b; };
    const chooser = document.createElement("select");
    chooser.setAttribute("aria-label", "Active branch");
    const badge = document.createElement("span");
    badge.className = "branch-status";
    badge.setAttribute("role", "status");
    const expand = makeButton("Expand branches");
    expand.setAttribute("aria-expanded", "false");
    const create = makeButton("Branch from cursor");
    const recalculate = makeButton("Recalculate");
    const all = makeButton("Recalculate all");
    const related = makeButton("Related features", "Highlight features related to the selected body, sketch, or timeline entry");
    related.onclick = () => actions.related();
    const clear = makeButton("Clear highlights");
    clear.onclick = actions.clearRelated;
    const state = document.createElement("span");
    state.className = "timeline-position";
    title.append(state);
    const end = document.createElement("button");
    const head = makeButton("Go to end");
    head.className = "timeline-head";
    root.replaceChildren(toolbar, row, lanes);
    row.append(title, track, head);
    track.append(list, end);
    toolbar.append(chooser, badge, recalculate, all, create, expand, related, clear);
    const notice = document.createElement("div");
    notice.className = "branch-notice";
    notice.hidden = true;
    notice.setAttribute("role", "status");
    document.querySelector("main")!.append(notice);
    const menu = document.createElement("div");
    menu.className = "timeline-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Timeline feature actions");
    menu.hidden = true;
    document.body.append(menu);
    const scroll = new Map<string, number>(), expanded = new Set<string>();
    let documentId = "", status: TimelineStatus | undefined, entries: TimelineEntry[] = [], selected: string | undefined, disabled = true, highlights: string[] = [];
    let menuFeature: string | undefined, dragging: string | undefined, computing: string[] = [];
    let restoreFocus: {
        after?: string;
        feature?: string;
    } | undefined;
    const label = (id: string) => status?.metadata[id]?.name ?? entries.find(e => e.id === id)?.type.concat(" · ", id) ?? id;
    const closeMenu = (focus = false) => { const id = menuFeature; menu.hidden = true; menuFeature = undefined; if (focus)
        [...list.querySelectorAll<HTMLButtonElement>(".timeline-feature")].find(b => b.dataset.feature === id)?.focus(); };
    document.addEventListener("pointerdown", event => { if (!menu.contains(event.target as Node))
        closeMenu(); });
    window.addEventListener("resize", () => closeMenu());
    menu.onkeydown = event => { event.stopPropagation(); if (event.key === "Escape" || event.key === "Tab") {
        event.preventDefault();
        closeMenu(true);
    } };
    function dialog(title: string, build: (body: HTMLElement) => (() => Promise<unknown>) | undefined, action = "Apply") {
        const d = document.createElement("dialog");
        d.className = "timeline-dialog";
        const heading = document.createElement("h2");
        heading.textContent = title;
        d.setAttribute("aria-label", title);
        const form = document.createElement("form"), body = document.createElement("div"), error = document.createElement("p");
        error.className = "error";
        error.setAttribute("role", "alert");
        const buttons = document.createElement("div");
        buttons.className = "actions";
        const cancel = makeButton("Cancel");
        cancel.onclick = () => d.close();
        const submit = makeButton(action);
        submit.type = "submit";
        const run = build(body);
        submit.hidden = !run;
        buttons.append(cancel, submit);
        form.append(body, error, buttons);
        d.append(heading, form);
        document.body.append(d);
        form.onsubmit = async (event) => {
            event.preventDefault();
            if (!run)
                return;
            submit.disabled = true;
            cancel.disabled = true;
            try {
                await run();
                d.close();
            }
            catch (e) {
                error.textContent = String(e);
            }
            finally {
                submit.disabled = false;
                cancel.disabled = false;
            }
        };
        d.onclose = () => d.remove();
        d.addEventListener("keydown", event => event.stopPropagation());
        d.showModal();
        return d;
    }
    function createAt(after: string | null) {
        dialog("Create branch", body => { const field = document.createElement("label"); field.textContent = "Branch name "; const input = document.createElement("input"); input.required = true; input.value = `Branch ${(status?.branches.length ?? 0) + 1}`; field.append(input); body.append(field); return () => actions.create(after, input.value); }, "Create branch");
    }
    async function mutation(id: string, action: TimelineAction) {
        try {
            const impact = await actions.inspect(id, action);
            dialog(action.type === "delete" ? "Delete feature and dependents" : "Move feature", body => {
                const summary = document.createElement("p");
                summary.textContent = impact.allowed ? (action.type === "delete" ? "The following features will be removed. This affects every listed branch." : "This move affects the following branches. Dependencies have been checked.") : "This move is blocked by dependencies:";
                body.append(summary);
                for (const conflict of impact.conflicts) {
                    const p = document.createElement("p");
                    p.textContent = conflict;
                    body.append(p);
                }
                for (const affected of impact.branches) {
                    const section = document.createElement("section"), h = document.createElement("h3");
                    h.textContent = status?.branches.find(b => b.id === affected.branch)?.name ?? affected.branch;
                    section.append(h);
                    const ul = document.createElement("ul");
                    for (const id of affected.features) {
                        const li = document.createElement("li");
                        li.textContent = label(id);
                        ul.append(li);
                    }
                    section.append(ul);
                    body.append(section);
                }
                return impact.allowed ? () => actions.apply(id, action, impact.revision) : undefined;
            }, action.type === "delete" ? "Delete listed features" : "Move");
        }
        catch (error) {
            dialog("Timeline change", body => { body.textContent = String(error); return undefined; });
        }
    }
    function metadata(id: string) {
        dialog("Feature name and color", body => {
            const nameLabel = document.createElement("label");
            nameLabel.textContent = "Name ";
            const name = document.createElement("input");
            name.value = status?.metadata[id]?.name ?? "";
            name.placeholder = label(id);
            nameLabel.append(name);
            const colorLabel = document.createElement("label");
            colorLabel.textContent = "Color ";
            const color = document.createElement("input");
            color.type = "color";
            color.value = status?.metadata[id]?.color ?? "#c5ddf0";
            colorLabel.append(color);
            const useLabel = document.createElement("label"), use = document.createElement("input");
            use.type = "checkbox";
            use.checked = !!status?.metadata[id]?.color;
            useLabel.append(use, " Use feature color");
            color.oninput = () => { use.checked = true; };
            body.append(nameLabel, colorLabel, useLabel);
            return () => actions.metadata(id, { name: name.value.trim() || null, color: use.checked ? color.value : null });
        });
    }
    async function recalc(branches?: string[]) {
        computing = branches ?? status?.branches.map(b => b.id) ?? [];
        render();
        try {
            await actions.recompute(branches);
        }
        catch (error) {
            dialog("Recalculation", body => { body.textContent = String(error); return undefined; });
        }
        finally {
            computing = [];
            render();
        }
    }
    function openMenu(id: string, x: number, y: number) {
        actions.select(id);
        menuFeature = id;
        menu.replaceChildren();
        const item = (text: string, action: () => void) => { const b = makeButton(text); b.setAttribute("role", "menuitem"); b.onclick = () => { closeMenu(true); action(); }; menu.append(b); };
        const entry = entries.find(e => e.id === id);
        if (entry?.type !== "branch")
            item("Edit", () => actions.edit(id));
        item("Branch after this feature", () => createAt(id));
        item("Name and color…", () => metadata(id));
        item("Highlight related features", () => actions.related(id));
        item("Replay after this feature", () => { void actions.replay(id).catch(error => dialog("Replay", body => { body.textContent = String(error); return undefined; })); });
        item("Delete…", () => { void mutation(id, { type: "delete" }); });
        menu.hidden = false;
        menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
        menu.querySelector("button")?.focus();
    }
    function drop(target: HTMLElement, before: string | null) {
        target.ondragover = event => { if (!disabled && dragging) {
            event.preventDefault();
            target.classList.add("timeline-drop");
        } };
        target.ondragleave = () => target.classList.remove("timeline-drop");
        target.ondrop = event => { event.preventDefault(); target.classList.remove("timeline-drop"); const id = dragging; dragging = undefined; if (id && id !== before && !disabled)
            void mutation(id, { type: "move", before }); };
    }
    function boundary(button: HTMLButtonElement, after: number) {
        button.type = "button";
        button.className = "timeline-boundary";
        button.dataset.after = String(after);
        button.dataset.tooltip = after === 0 ? "Show empty scene" : `Show state after feature ${after}`;
        button.setAttribute("aria-label", button.dataset.tooltip);
        button.setAttribute("aria-current", String(status?.cursor === after));
        button.tabIndex = status?.cursor === after ? 0 : -1;
        button.disabled = disabled;
        button.onclick = () => actions.seek(after);
    }
    function iconButton(entry: TimelineEntry, branch: BranchInfo | undefined, index: number, active: boolean) {
        const b = makeButton("");
        b.className = "timeline-feature";
        b.dataset.feature = entry.id;
        b.innerHTML = featureIcons[entry.type];
        b.querySelectorAll("[id]").forEach(n => n.removeAttribute("id"));
        b.querySelector("svg")?.removeAttribute("aria-labelledby");
        b.querySelector("svg")?.setAttribute("aria-hidden", "true");
        const base = entry.type === "branch" ? (status?.branches.find(br => br.id === entry.id)?.name ?? "Branch") : `${entry.type === "sketch" ? "Sketch" : entry.type === "revolve" ? "Revolve" : "Extrude"} ${index}`;
        const name = status?.metadata[entry.id]?.name ?? base;
        b.dataset.tooltip = `${name} · ${entry.id}${active ? " · Right-click for actions" : " · Activate branch to edit"}`;
        b.setAttribute("aria-label", `${name} timeline feature`);
        b.setAttribute("aria-pressed", String(entry.id === selected));
        b.disabled = disabled;
        const color = status?.metadata[entry.id]?.color;
        if (color)
            b.style.setProperty("--feature-color", color);
        b.classList.toggle("timeline-colored", !!color);
        b.classList.toggle("timeline-related", highlights.includes(entry.id));
        const diagnostic = branch?.diagnostics.find(d => d.feature === entry.id);
        if (diagnostic) {
            b.dataset.diagnostic = diagnostic.kind;
            b.dataset.tooltip += ` · ${diagnostic.message}`;
        }
        b.onclick = () => { if (active)
            actions.select(entry.id);
        else if (branch)
            void actions.activate(branch.id).catch(() => { }); };
        if (active) {
            b.oncontextmenu = event => { event.preventDefault(); if (!disabled)
                openMenu(entry.id, event.clientX, event.clientY); };
            b.onkeydown = event => { if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) {
                event.preventDefault();
                const r = b.getBoundingClientRect();
                if (!disabled)
                    openMenu(entry.id, r.left, r.top);
            } };
            b.ondblclick = () => { if (!disabled && entry.type === "sketch")
                actions.edit(entry.id); };
            b.draggable = !disabled;
            b.ondragstart = event => { dragging = entry.id; event.dataTransfer?.setData("text/plain", entry.id); };
            b.ondragend = () => { dragging = undefined; };
            drop(b, entry.id);
        }
        return b;
    }
    function render() {
        const branch = status?.branches.find(b => b.id === status?.branch), pending = computing.includes(status?.branch ?? "");
        chooser.replaceChildren(...(status?.branches ?? []).map(b => { const option = document.createElement("option"); option.value = b.id; option.textContent = `${b.name} — ${computing.includes(b.id) ? "↻ Recalculating" : branchLabels[b.state]}`; return option; }));
        chooser.value = status?.branch ?? "";
        chooser.disabled = disabled || !!computing.length;
        badge.textContent = pending ? "↻ Recalculating" : branch ? branchLabels[branch.state] : "";
        badge.dataset.state = pending ? "recalculating" : branch?.state;
        for (const b of [create, recalculate, all, expand, related, clear])
            b.disabled = disabled || !!computing.length;
        create.disabled ||= branch?.state !== "upToDate";
        expand.hidden = (status?.branches.length ?? 0) < 2;
        all.hidden = expand.hidden;
        clear.hidden = !highlights.length;
        expand.textContent = expanded.has(documentId) ? "Collapse branches" : "Expand branches";
        expand.setAttribute("aria-expanded", String(expanded.has(documentId)));
        state.textContent = `${status?.cursor ?? 0} / ${status?.head ?? 0}`;
        head.disabled = disabled || status?.cursor === status?.head;
        notice.hidden = !branch || branch.state === "upToDate" && !pending;
        notice.dataset.state = pending ? "recalculating" : branch?.state;
        notice.replaceChildren();
        if (!notice.hidden && branch) {
            const strong = document.createElement("strong");
            strong.textContent = `${branch.name} · ${pending ? "Recalculating" : branchLabels[branch.state]}`;
            const detail = document.createElement("span");
            detail.textContent = pending ? "Showing the last successful result while recalculating." : branch.state === "stale" ? "Showing an older result. Shared features changed; recalculate this branch before adding geometry." : branch.state === "failed" ? "Recalculation failed. Showing the last successful result; repair the highlighted feature." : "Some references are unavailable. Cached geometry is shown; repair the highlighted references.";
            notice.append(strong, detail);
            const run = makeButton("Recalculate branch");
            run.disabled = disabled || pending;
            run.onclick = () => void recalc([branch.id]);
            notice.append(run);
            const failure = branch.diagnostics.find(d => d.kind !== "blocked");
            if (failure) {
                const fix = makeButton("Edit affected feature");
                fix.disabled = disabled;
                fix.onclick = () => actions.edit(failure.feature);
                notice.append(fix);
            }
        }
        const counts = { sketch: 0, extrude: 0, revolve: 0, branch: 0 };
        list.replaceChildren(...entries.map((entry, i) => { const li = document.createElement("li"); li.dataset.feature = entry.id; li.classList.toggle("timeline-future", i >= (status?.cursor ?? entries.length)); const c = document.createElement("button"); boundary(c, i); li.append(c, iconButton(entry, branch, ++counts[entry.type], true)); return li; }));
        boundary(end, entries.length);
        drop(end, null);
        root.classList.toggle("timeline-expanded", expanded.has(documentId));
        lanes.replaceChildren();
        if (expanded.has(documentId) && status) {
            for (const other of status.branches.filter(b => b.id !== status!.branch)) {
                const lane = document.createElement("div");
                lane.className = "timeline-lane";
                lane.dataset.branch = other.id;
                const label = makeButton(`${other.name} — ${computing.includes(other.id) ? "↻ Recalculating" : branchLabels[other.state]}`);
                label.className = "timeline-lane-label";
                label.dataset.state = other.state;
                label.disabled = disabled;
                label.onclick = () => void actions.activate(other.id).catch(() => { });
                lane.append(label);
                const icons = document.createElement("div");
                icons.className = "timeline-lane-icons";
                const numbers = { sketch: 0, extrude: 0, revolve: 0, branch: 0 };
                for (const e of other.entries) {
                    const slot = document.createElement("span");
                    slot.append(iconButton(e, other, ++numbers[e.type], false));
                    icons.append(slot);
                }
                lane.append(icons);
                const run = makeButton("Recalculate", "Recalculate only this branch");
                run.disabled = disabled || !!computing.length;
                run.onclick = () => void recalc([other.id]);
                lane.append(run);
                lanes.append(lane);
            }
        }
        root.style.setProperty("--lane-count", String(lanes.childElementCount));
        document.body.style.setProperty("--timeline-height", `${70 + Math.min(4, lanes.childElementCount) * 38}px`);
    }
    chooser.onchange = () => void actions.activate(chooser.value).catch(() => { });
    create.onclick = () => createAt(entries[(status?.cursor ?? 0) - 1]?.id ?? null);
    recalculate.onclick = () => void recalc(status ? [status.branch] : []);
    all.onclick = () => void recalc();
    expand.onclick = () => { if (expanded.has(documentId))
        expanded.delete(documentId);
    else
        expanded.add(documentId); render(); };
    head.onclick = () => actions.seek(status?.head ?? 0);
    track.onscroll = () => { if (documentId)
        scroll.set(documentId, track.scrollLeft); for (const icons of lanes.querySelectorAll<HTMLElement>(".timeline-lane-icons"))
        icons.scrollLeft = track.scrollLeft; };
    track.onkeydown = event => { if (!(event.target instanceof HTMLElement) || !event.target.matches(".timeline-boundary"))
        return; let next = status?.cursor ?? 0; if (event.key === "ArrowLeft")
        next--;
    else if (event.key === "ArrowRight")
        next++;
    else if (event.key === "Home")
        next = 0;
    else if (event.key === "End")
        next = status?.head ?? 0;
    else
        return; event.preventDefault(); if (!disabled)
        actions.seek(Math.max(0, Math.min(status?.head ?? 0, next))); };
    return { render(id: string, items: TimelineEntry[], next: TimelineStatus | undefined, selection: string | undefined, locked: boolean, related: string[] = []) {
            closeMenu();
            const focus = document.activeElement instanceof HTMLElement && track.contains(document.activeElement) ? document.activeElement.dataset : undefined;
            if (focus)
                restoreFocus = { after: focus.after, feature: focus.feature };
            const switched = documentId !== id;
            if (switched)
                restoreFocus = undefined;
            documentId = id;
            entries = items;
            status = next;
            selected = selection;
            disabled = locked;
            highlights = related;
            render();
            if (switched)
                track.scrollLeft = scroll.get(id) ?? 0;
            if (restoreFocus && !disabled) {
                const focus = restoreFocus.after !== undefined ? track.querySelector<HTMLButtonElement>(`[data-after="${status?.cursor}"]`) : [...track.querySelectorAll<HTMLButtonElement>(".timeline-feature")].find(b => b.dataset.feature === restoreFocus!.feature);
                restoreFocus = undefined;
                focus?.focus({ preventScroll: true });
                focus?.scrollIntoView({ block: "nearest", inline: "nearest" });
            }
        } };
}
