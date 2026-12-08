// Small UI building blocks: element helper, modal dialogs, menus, toasts, color palette.

type Attrs = Record<string, string | number | boolean | ((e: Event) => void) | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === "function") el.addEventListener(k.replace(/^on/, "").toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else if (k === "html") el.innerHTML = String(v);
    else if (v === true) el.setAttribute(k, "");
    else if (k in el && k !== "list" && k !== "style") (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

// ---------- modal ----------

export interface ModalHandle {
  el: HTMLElement;
  body: HTMLElement;
  close(): void;
}

/** Open a dialog. `buttons`: [label, onClick (return false to keep open), primary?]. */
export function modal(
  title: string,
  body: Node,
  buttons: [string, () => unknown, boolean?][],
  opts: { width?: number; onClose?: () => void } = {},
): ModalHandle {
  const prevFocus = document.activeElement as HTMLElement | null;
  const overlay = h("div", { class: "overlay" });
  const box = h("div", { class: "dialog", role: "dialog", "aria-label": title });
  if (opts.width) box.style.width = `${opts.width}px`;
  const bodyEl = h("div", { class: "dlg-body" }, body);
  const foot = h("div", { class: "dlg-foot" });
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
    opts.onClose?.();
    prevFocus?.focus({ preventScroll: true });
  };
  for (const [label, fn, primary] of buttons) {
    const b = h("button", { class: primary ? "btn primary" : "btn", type: "button", text: label });
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        const r = await fn();
        if (r !== false) close();
      } finally {
        b.disabled = false;
      }
    });
    foot.append(b);
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    } else if (e.key === "Enter" && !e.isComposing && (e.target as HTMLElement).tagName === "INPUT") {
      const primary = foot.querySelector<HTMLButtonElement>(".btn.primary");
      if (primary) {
        e.preventDefault();
        primary.click();
      }
    }
  };
  document.addEventListener("keydown", onKey, true);
  box.append(h("div", { class: "dlg-head" }, h("span", { text: title }), h("button", { class: "x", type: "button", "aria-label": "닫기", onclick: close }, "×")), bodyEl, foot);
  overlay.append(box);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });
  document.body.append(overlay);
  const first = bodyEl.querySelector<HTMLElement>("input,textarea,select") ?? foot.querySelector<HTMLElement>(".btn.primary");
  setTimeout(() => first?.focus(), 0);
  return { el: box, body: bodyEl, close };
}

export function alertBox(title: string, msg: string) {
  return new Promise<void>((res) => {
    modal(title, h("p", { class: "msg", text: msg }), [["확인", () => res(), true]], { onClose: () => res() });
  });
}

export function confirmBox(title: string, msg: string, ok = "확인", danger = false): Promise<boolean> {
  return new Promise((res) => {
    let done = false;
    const m = modal(title, h("p", { class: "msg", text: msg }), [
      ["취소", () => { done = true; res(false); }],
      [ok, () => { done = true; res(true); }, true],
    ], { onClose: () => { if (!done) res(false); } });
    if (danger) m.el.querySelector(".btn.primary")?.classList.add("danger");
  });
}

/** Three-way: save / don't save / cancel. */
export function askSave(name: string): Promise<"save" | "discard" | "cancel"> {
  return new Promise((res) => {
    let done = false;
    const pick = (v: "save" | "discard" | "cancel") => () => { done = true; res(v); };
    modal("저장하지 않은 변경", h("p", { class: "msg", text: `'${name}'의 변경 내용을 저장할까요?` }), [
      ["취소", pick("cancel")],
      ["저장 안 함", pick("discard")],
      ["저장", pick("save"), true],
    ], { onClose: () => { if (!done) res("cancel"); } });
  });
}

export function promptBox(title: string, label: string, value = ""): Promise<string | null> {
  return new Promise((res) => {
    let done = false;
    const input = h("input", { type: "text", class: "inp", value });
    modal(title, h("label", { class: "field" }, h("span", { text: label }), input), [
      ["취소", () => { done = true; res(null); }],
      ["확인", () => { done = true; res(input.value); }, true],
    ], { onClose: () => { if (!done) res(null); } });
    setTimeout(() => input.select(), 0);
  });
}

// ---------- menu ----------

export type MenuItem =
  | { label: string; key?: string; action: () => void; disabled?: boolean; checked?: boolean }
  | { sep: true }
  | { label: string; sub: MenuItem[] };

let openMenu: HTMLElement | null = null;

export function closeMenu() {
  openMenu?.remove();
  openMenu = null;
}

export function showMenu(x: number, y: number, items: MenuItem[], parent?: HTMLElement): HTMLElement {
  if (!parent) closeMenu();
  const m = h("div", { class: "menu", role: "menu" });
  for (const it of items) {
    if ("sep" in it) {
      m.append(h("div", { class: "menu-sep" }));
      continue;
    }
    const row = h("button", { class: "menu-item", type: "button", role: "menuitem" });
    row.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus (copy / cut act on the grid)
    row.append(h("span", { class: "mi-check", text: "checked" in it && it.checked ? "✓" : "" }), h("span", { class: "mi-label", text: it.label }));
    if ("sub" in it) {
      row.append(h("span", { class: "mi-key", text: "›" }));
      let child: HTMLElement | null = null;
      row.addEventListener("mouseenter", () => {
        m.querySelectorAll(".menu.sub").forEach((e) => e.remove());
        const r = row.getBoundingClientRect();
        child = showMenu(r.right - 2, r.top - 4, it.sub, m);
        child.classList.add("sub");
      });
    } else {
      if (it.key) row.append(h("span", { class: "mi-key", text: it.key }));
      if (it.disabled) row.disabled = true;
      row.addEventListener("mouseenter", () => m.querySelectorAll(".menu.sub").forEach((e) => e.remove()));
      row.addEventListener("click", () => {
        closeMenu();
        it.action();
      });
    }
    m.append(row);
  }
  (parent ?? document.body).append(m);
  if (parent) m.style.position = "fixed";
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
  m.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
  if (!parent) {
    openMenu = m;
    setTimeout(() => {
      const off = (e: MouseEvent) => {
        if (openMenu && !openMenu.contains(e.target as Node)) {
          closeMenu();
          document.removeEventListener("mousedown", off, true);
        }
      };
      document.addEventListener("mousedown", off, true);
    }, 0);
  }
  return m;
}

export function menuFrom(btn: HTMLElement, items: MenuItem[]) {
  const r = btn.getBoundingClientRect();
  showMenu(r.left, r.bottom + 2, items);
}

// ---------- toast ----------

export function toast(msg: string, action?: { label: string; run: () => void }, ms = 4000) {
  const host = document.getElementById("toasts")!;
  const t = h("div", { class: "toast" }, h("span", { text: msg }));
  if (action) t.append(h("button", { class: "link", type: "button", text: action.label, onclick: () => { action.run(); t.remove(); } }));
  host.append(t);
  setTimeout(() => t.remove(), ms);
}

// ---------- color palette ----------

const PALETTE = [
  ["#000000", "#434343", "#666666", "#999999", "#B7B7B7", "#D9D9D9", "#EFEFEF", "#F3F3F3", "#FFFFFF"],
  ["#C00000", "#FF0000", "#FFC000", "#FFFF00", "#92D050", "#00B050", "#00B0F0", "#0070C0", "#7030A0"],
  ["#F8CBAD", "#FCE4D6", "#FFF2CC", "#FFFFE0", "#E2EFDA", "#C6EFCE", "#DDEBF7", "#D9E1F2", "#E4DFEC"],
  ["#F4B084", "#FFD966", "#FFE699", "#A9D08E", "#9BC2E6", "#8EA9DB", "#B4A7D6", "#D5A6BD", "#F2F2F2"],
  ["#833C0B", "#7F6000", "#375623", "#1F4E78", "#203764", "#3F3151", "#44546A", "#262626", "#595959"],
];

export function colorMenu(btn: HTMLElement, noneLabel: string, pick: (c: string | undefined) => void) {
  closeMenu();
  const m = h("div", { class: "menu palette" });
  m.append(h("button", { class: "menu-item", type: "button", text: noneLabel, onclick: () => { closeMenu(); pick(undefined); } }));
  const grid = h("div", { class: "swatches" });
  for (const row of PALETTE)
    for (const c of row) {
      const sw = h("button", { class: "swatch", type: "button", title: c, "aria-label": c, onclick: () => { closeMenu(); pick(c); } });
      sw.style.background = c;
      grid.append(sw);
    }
  const custom = h("input", { type: "color", class: "custom-color", title: "다른 색" });
  custom.addEventListener("change", () => {
    closeMenu();
    pick(custom.value.toUpperCase());
  });
  m.append(grid, h("label", { class: "custom-row" }, h("span", { text: "다른 색…" }), custom));
  document.body.append(m);
  const r = btn.getBoundingClientRect();
  m.style.left = `${Math.min(r.left, window.innerWidth - 240)}px`;
  m.style.top = `${r.bottom + 2}px`;
  openMenu = m;
  setTimeout(() => {
    const off = (e: MouseEvent) => {
      if (openMenu && !openMenu.contains(e.target as Node)) {
        closeMenu();
        document.removeEventListener("mousedown", off, true);
      }
    };
    document.addEventListener("mousedown", off, true);
  }, 0);
}
