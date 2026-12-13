import { bindRibbonPaints } from "./theme";
import axisIcon from "./icons/axis.svg?raw";
import type { Scene, DependencyGraph, DependencyNode } from "@pamatcad/sdk";
import { featureIcons, branchLabels } from "./timeline";
import "./inspectors.css";
const text = (tag: string, value: string) => { const node = document.createElement(tag); node.textContent = value; return node; };
const bytes = (value: number | null) => value === null ? "Not measured" : value < 1024 ? `${value} B` : value < 1024 ** 2 ? `${(value / 1024).toFixed(1)} KiB` : `${(value / 1024 ** 2).toFixed(1)} MiB`;
export function initInspectors(current: () => Scene | undefined, select: (id: string, related: string[]) => void, repair: (id: string) => void) {
    const layouts = new Map<string, Map<string, [
        number,
        number
    ]>>();
    const dialog = document.createElement("dialog");
    dialog.id = "scene-inspector";
    dialog.setAttribute("aria-labelledby", "inspector-title");
    const header = document.createElement("header");
    const title = text("h2", "");
    title.id = "inspector-title";
    const refresh = text("button", "Refresh") as HTMLButtonElement;
    const close = text("button", "Close") as HTMLButtonElement;
    close.onclick = () => dialog.close();
    header.append(title, refresh, close);
    const content = document.createElement("div");
    content.className = "inspector-content";
    dialog.append(header, content);
    document.body.append(dialog);
    dialog.addEventListener("keydown", event => event.stopPropagation());
    let generation = 0;
    async function show(kind: "graph" | "cache") {
        const scene = current();
        if (!scene)
            return;
        const run = ++generation;
        title.textContent = kind === "graph" ? "Dependency graph" : "Cache breakdown";
        dialog.dataset.kind = kind;
        refresh.disabled = true;
        content.replaceChildren(text("p", "Loading…"));
        if (!dialog.open)
            dialog.showModal();
        refresh.onclick = () => { void show(kind); };
        try {
            if (kind === "graph") {
                const [graph, status] = await Promise.all([scene.dependencies(), scene.timeline.status()]);
                if (run === generation)
                    renderGraph(graph, `${scene.id}:${status.branch}`, status.branches.find(b => b.id === status.branch));
            }
            else {
                const data = await scene.cache.breakdown();
                if (run !== generation)
                    return;
                const summary = text("p", `${data.residentShapes} resident shapes · ${data.pinnedShapes} pinned · ${data.checkpoints} checkpoints`);
                const budget = text("p", `Shape budget ${bytes(data.budgetBytes)} · Resident ${bytes(data.residentBytes)} · Pinned ${bytes(data.pinnedBytes)} · Evictable ${bytes(data.evictableBytes)}`);
                const table = document.createElement("table");
                const thead = document.createElement("thead"), tr = document.createElement("tr");
                for (const label of ["Category", "Entries", "Size", "Accounting"])
                    tr.append(text("th", label));
                thead.append(tr);
                table.append(thead);
                const tbody = document.createElement("tbody");
                for (const row of data.categories) {
                    const tr = document.createElement("tr");
                    for (const value of [row.name, String(row.entries), bytes(row.bytes), row.accounting])
                        tr.append(text("td", value));
                    tbody.append(tr);
                }
                table.append(tbody);
                const counters = text("p", `Cache hits ${data.hits} · Restores ${data.restores} · Evictions ${data.evictions} · Solid evaluations ${data.modelingEvaluations}`);
                content.replaceChildren(summary, budget, table, counters, ...data.notes.map(note => text("p", note)));
            }
        }
        catch (error) {
            if (run === generation)
                content.replaceChildren(text("p", `Could not load inspector: ${String(error)}`));
        }
        finally {
            if (run === generation)
                refresh.disabled = false;
        }
    }
    function renderGraph(graph: DependencyGraph, layoutKey: string, branch?: import("@pamatcad/sdk").BranchInfo) {
        const toolbar = document.createElement("div");
        toolbar.className = "graph-toolbar";
        const search = document.createElement("input");
        search.type = "search";
        search.placeholder = "Find feature or parameter";
        search.setAttribute("aria-label", "Find feature or parameter");
        const fit = text("button", "Fit") as HTMLButtonElement;
        const minus = text("button", "−") as HTMLButtonElement;
        minus.setAttribute("aria-label", "Zoom out");
        const plus = text("button", "+") as HTMLButtonElement;
        plus.setAttribute("aria-label", "Zoom in");
        const reset = text("button", "Reset layout") as HTMLButtonElement;
        toolbar.append(search, minus, plus, fit, reset, text("span", `${graph.nodes.length} nodes · ${graph.edges.length} inputs · Read only`));
        const split = document.createElement("div");
        split.className = "graph-split";
        const canvas = document.createElement("div");
        canvas.className = "graph-canvas";
        canvas.setAttribute("aria-label", "Dependency graph canvas");
        const world = document.createElement("div");
        world.className = "graph-world";
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.classList.add("graph-edges");
        const defs = document.createElementNS(svg.namespaceURI, "defs");
        const marker = document.createElementNS(svg.namespaceURI, "marker");
        marker.setAttribute("id", "dependency-arrow");
        marker.setAttribute("viewBox", "0 0 10 10");
        marker.setAttribute("refX", "9");
        marker.setAttribute("refY", "5");
        marker.setAttribute("markerWidth", "7");
        marker.setAttribute("markerHeight", "7");
        marker.setAttribute("orient", "auto-start-reverse");
        const tip = document.createElementNS(svg.namespaceURI, "path");
        tip.setAttribute("d", "M 1 1 L 9 5 L 1 9");
        marker.append(tip);
        defs.append(marker);
        svg.append(defs);
        world.append(svg);
        canvas.append(world);
        const details = document.createElement("aside");
        details.className = "graph-details";
        details.append(text("p", "Select a node to inspect its inputs and consumers. Drag nodes to arrange them; drag the background to pan; scroll to zoom."));
        split.append(canvas, details);
        content.replaceChildren(toolbar, split);
        if (branch) {
            const branchState = text("p", `${branch.name} · ${branchLabels[branch.state]}${branch.state === "upToDate" ? "" : " · Definitions are current; evaluated output relationships may reflect the last successful result."}`);
            branchState.className = "graph-state";
            branchState.dataset.state = branch.state;
            content.prepend(branchState);
        }
        if (graph.diagnostics.length)
            content.append(...graph.diagnostics.map(d => text("p", d)));
        if (!graph.nodes.length) {
            canvas.append(text("p", "No completed features yet."));
            return;
        }
        const nodes = new Map(graph.nodes.map(n => [n.id, n]));
        const levels = new Map<string, number>();
        function level(id: string, visiting = new Set<string>()): number {
            if (levels.has(id))
                return levels.get(id)!;
            if (visiting.has(id))
                return 0;
            visiting.add(id);
            const value = Math.max(0, ...(graph.inputs[id] ?? []).filter(s => nodes.has(s)).map(s => level(s, new Set(visiting)) + (nodes.get(id)?.kind === "query" || nodes.get(id)?.kind === "parameter" ? 0 : 1)));
            levels.set(id, value);
            return value;
        }
        const positions = new Map<string, [
            number,
            number
        ]>(), rows = new Map<number, number>();
        for (const node of graph.nodes) {
            const col = level(node.id), row = rows.get(col) ?? 0;
            rows.set(col, row + 1);
            positions.set(node.id, [24 + col * 220, 24 + row * 92]);
        }
        const automatic = new Map([...positions].map(([id, p]) => [id, [...p] as [
                number,
                number
            ]]));
        for (const [id, position] of layouts.get(layoutKey) ?? [])
            if (positions.has(id))
                positions.set(id, [...position]);
        let w = Math.max(...[...positions.values()].map(p => p[0])) + 210, h = Math.max(...[...positions.values()].map(p => p[1])) + 92;
        world.style.width = `${w}px`;
        world.style.height = `${h}px`;
        svg.setAttribute("width", String(w));
        svg.setAttribute("height", String(h));
        const buttons = new Map<string, HTMLButtonElement>();
        const paths: {
            edge: DependencyGraph["edges"][number];
            path: SVGPathElement;
        }[] = [];
        for (const edge of graph.edges) {
            const a = positions.get(edge.source), b = positions.get(edge.target);
            if (!a || !b)
                continue;
            const path = document.createElementNS(svg.namespaceURI, "path") as SVGPathElement;
            path.setAttribute("d", `M ${a[0] + 180} ${a[1] + 27} C ${a[0] + 205} ${a[1] + 27}, ${b[0] - 25} ${b[1] + 27}, ${b[0]} ${b[1] + 27}`);
            path.setAttribute("marker-end", "url(#dependency-arrow)");
            path.setAttribute("data-source", edge.source);
            path.setAttribute("data-target", edge.target);
            const title = document.createElementNS(svg.namespaceURI, "title");
            title.textContent = `${edge.role}: ${edge.inputPath}`;
            path.append(title);
            svg.append(path);
            paths.push({ edge, path });
        }
        const choose = (node: DependencyNode) => {
            for (const [id, button] of buttons)
                button.setAttribute("aria-pressed", String(id === node.id));
            for (const { edge, path } of paths)
                path.classList.toggle("related", edge.source === node.id || edge.target === node.id);
            if (node.feature || node.kind === "parameter" || node.kind === "axis") {
                const related = new Set<string>(node.feature ? [node.feature] : []);
                const affected = [...(graph.affected[node.id] ?? []), ...(node.kind === "parameter" && node.feature ? graph.affected[node.feature] ?? [] : [])];
                for (const id of affected) {
                    const owner = nodes.get(id)?.feature;
                    if (owner)
                        related.add(owner);
                }
                select(node.feature ?? node.id, [...related]);
            }
            details.replaceChildren(text("h3", node.label), text("p", node.id), text("p", `Definition ${node.definitionVersion}`));
            const links = (label: string, direction: "source" | "target") => {
                details.append(text("h4", label));
                const edges = graph.edges.filter(e => direction === "source" ? e.target === node.id : e.source === node.id);
                if (!edges.length)
                    details.append(text("p", "None"));
                for (const edge of edges) {
                    const other = nodes.get(edge[direction]);
                    const button = text("button", `${other?.label ?? edge[direction]} · ${edge.role}`) as HTMLButtonElement;
                    button.className = "graph-link";
                    button.disabled = !other;
                    button.title = `${edge.inputPath}\n${edge.reference}`;
                    button.onclick = () => { if (other)
                        choose(other); };
                    details.append(button, text("small", edge.inputPath));
                }
            };
            links("Inputs", "source");
            links("Consumers", "target");
            details.append(text("p", `${graph.affected[node.id]?.length ?? 0} transitive dependents`));
            for (const diagnostic of node.diagnostics)
                details.append(text("p", diagnostic));
            if (node.feature && node.diagnostics.length && ["sketch", "extrude", "revolve"].includes(node.kind)) {
                const edit = text("button", "Edit feature to repair") as HTMLButtonElement;
                edit.onclick = () => { dialog.close(); repair(node.feature!); };
                details.append(edit);
            }
        };
        for (const node of graph.nodes) {
            const button = document.createElement("button");
            button.className = "graph-node";
            button.dataset.node = node.id;
            const icon = node.kind === "axis" ? axisIcon : featureIcons[node.kind as keyof typeof featureIcons];
            if (icon) {
                const span = document.createElement("span");
                span.innerHTML = icon;
                bindRibbonPaints(span);
                span.querySelectorAll("[id]").forEach(n => n.removeAttribute("id"));
                span.querySelector("svg")!.removeAttribute("aria-labelledby");
                span.querySelector("svg")!.setAttribute("aria-hidden", "true");
                button.append(span);
            }
            button.append(text("strong", node.label), text("small", node.kind));
            const [x, y] = positions.get(node.id)!;
            button.style.left = `${x}px`;
            button.style.top = `${y}px`;
            let origin: [
                number,
                number,
                number,
                number
            ] | undefined, moved = false, suppressClick = false;
            button.onpointerdown = event => {
                if (event.button !== 0)
                    return;
                const p = positions.get(node.id)!;
                origin = [event.clientX, event.clientY, p[0], p[1]];
                moved = false;
                button.setPointerCapture(event.pointerId);
            };
            button.onpointermove = event => {
                if (!origin)
                    return;
                const dx = event.clientX - origin[0], dy = event.clientY - origin[1];
                if (!moved && Math.hypot(dx, dy) < 3)
                    return;
                moved = true;
                positions.set(node.id, [Math.max(0, origin[2] + dx / zoom), Math.max(0, origin[3] + dy / zoom)]);
                updateLayout();
            };
            button.onpointerup = event => {
                if (!origin)
                    return;
                origin = undefined;
                suppressClick = moved;
                if (button.hasPointerCapture(event.pointerId))
                    button.releasePointerCapture(event.pointerId);
                if (moved)
                    layouts.set(layoutKey, new Map([...positions].map(([id, p]) => [id, [...p] as [
                            number,
                            number
                        ]])));
            };
            button.onpointercancel = () => { origin = undefined; suppressClick = false; };
            button.onclick = () => { if (suppressClick) {
                suppressClick = false;
                return;
            } choose(node); };
            button.setAttribute("aria-pressed", "false");
            world.append(button);
            buttons.set(node.id, button);
        }
        function updateLayout() {
            for (const [id, p] of positions) {
                const button = buttons.get(id)!;
                button.style.left = `${p[0]}px`;
                button.style.top = `${p[1]}px`;
            }
            for (const { edge, path } of paths) {
                const a = positions.get(edge.source)!, b = positions.get(edge.target)!;
                path.setAttribute("d", `M ${a[0] + 180} ${a[1] + 27} C ${a[0] + 205} ${a[1] + 27}, ${b[0] - 25} ${b[1] + 27}, ${b[0]} ${b[1] + 27}`);
            }
            w = Math.max(...[...positions.values()].map(p => p[0])) + 210;
            h = Math.max(...[...positions.values()].map(p => p[1])) + 92;
            world.style.width = `${w}px`;
            world.style.height = `${h}px`;
            svg.setAttribute("width", String(w));
            svg.setAttribute("height", String(h));
        }
        reset.onclick = () => { layouts.delete(layoutKey); positions.clear(); for (const [id, p] of automatic)
            positions.set(id, [...p]); updateLayout(); fit.click(); };
        let zoom = 1, x = 0, y = 0;
        const transform = () => { world.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`; };
        const scale = (next: number, cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2) => {
            next = Math.max(.15, Math.min(2, next));
            x = cx - (cx - x) * next / zoom;
            y = cy - (cy - y) * next / zoom;
            zoom = next;
            transform();
        };
        fit.onclick = () => { zoom = Math.max(.15, Math.min(1, canvas.clientWidth / w, canvas.clientHeight / h)); x = (canvas.clientWidth - w * zoom) / 2; y = (canvas.clientHeight - h * zoom) / 2; transform(); };
        plus.onclick = () => scale(zoom * 1.2);
        minus.onclick = () => scale(zoom / 1.2);
        canvas.onwheel = event => { event.preventDefault(); const r = canvas.getBoundingClientRect(); scale(zoom * Math.exp(-event.deltaY * .001), event.clientX - r.left, event.clientY - r.top); };
        let drag: [
            number,
            number
        ] | undefined;
        canvas.onpointerdown = event => { if ((event.target as Element).closest("button"))
            return; drag = [event.clientX - x, event.clientY - y]; canvas.setPointerCapture(event.pointerId); };
        canvas.onpointermove = event => { if (drag) {
            x = event.clientX - drag[0];
            y = event.clientY - drag[1];
            transform();
        } };
        canvas.onpointerup = canvas.onpointercancel = () => { drag = undefined; };
        search.oninput = () => { const q = search.value.toLowerCase(); for (const node of graph.nodes)
            buttons.get(node.id)!.classList.toggle("search-match", !!q && `${node.label} ${node.id}`.toLowerCase().includes(q)); };
        search.onkeydown = event => { if (event.key === "Enter") {
            const found = graph.nodes.find(n => `${n.label} ${n.id}`.toLowerCase().includes(search.value.toLowerCase()));
            if (found) {
                choose(found);
                const p = positions.get(found.id)!;
                x = canvas.clientWidth / 2 - (p[0] + 90) * zoom;
                y = canvas.clientHeight / 2 - (p[1] + 27) * zoom;
                transform();
            }
        } };
        requestAnimationFrame(() => { zoom = .9; x = 8; y = Math.max(8, (canvas.clientHeight - h * zoom) / 2); transform(); });
    }
    return { graph: () => { void show("graph"); }, cache: () => { void show("cache"); } };
}
