// Template gallery, "fill the form" dialog (generation), and "save as template".

import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { toTSV } from "./clipboard";
import { api, errText, today, type TemplateEntry, type TemplateInfo } from "./ipc";
import type { SheetData } from "./model";
import { confirmBox, h, modal, showMenu, toast } from "./ui";

export interface GalleryActions {
  blank(): void;
  /** Generate from a template (opens the form). */
  use(sheet: SheetData, name: string, templateKey: string): void;
  /** Open the template itself (placeholders visible) to edit it. */
  openRaw(sheet: SheetData, entry: TemplateEntry): void;
  /** Add a sheet (e.g. a form spec) to the workbook. */
  addSheet(sheet: SheetData): void;
}

export async function showGallery(actions: GalleryActions) {
  let list: TemplateEntry[];
  try {
    list = await api.listTemplates();
  } catch (e) {
    toast(errText(e));
    return;
  }
  const body = h("div", { class: "gallery" });
  let dlg: ReturnType<typeof modal> | null = null;

  const card = (title: string, desc: string, icon: string, onUse: () => void, more?: (btn: HTMLElement) => void) => {
    const c = h(
      "div",
      { class: "tcard", tabindex: 0, role: "button" },
      h("div", { class: "tc-icon", html: icon }),
      h("div", { class: "tc-text" }, h("div", { class: "tc-title", text: title }), h("div", { class: "tc-desc", text: desc })),
    );
    c.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".tc-more")) return;
      dlg?.close();
      onUse();
    });
    c.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        dlg?.close();
        onUse();
      }
    });
    if (more) {
      const b = h("button", { class: "tc-more", type: "button", title: "더 보기", "aria-label": "더 보기", text: "⋯" });
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        more(b);
      });
      c.append(b);
    }
    return c;
  };

  const load = async (t: TemplateEntry) => api.loadTemplate(t.id);
  const moreFor = (t: TemplateEntry) => (btn: HTMLElement) => {
    const r = btn.getBoundingClientRect();
    showMenu(r.left, r.bottom, [
      {
        label: "양식 설계서 (항목 매핑) 보기",
        action: async () => {
          showSpec(await load(t), t.name, t.id, actions.addSheet);
        },
      },
      {
        label: "양식 원본 열기 (편집)",
        action: async () => {
          dlg?.close();
          actions.openRaw(await load(t), t);
        },
      },
      ...(t.builtin
        ? []
        : [
            { sep: true as const },
            {
              label: "템플릿 삭제",
              action: async () => {
                if (!(await confirmBox("템플릿 삭제", `'${t.name}' 템플릿을 삭제할까요?`, "삭제", true))) return;
                try {
                  await api.deleteTemplate(t.id);
                  dlg?.close();
                  showGallery(actions);
                } catch (e) {
                  toast(errText(e));
                }
              },
            },
          ]),
    ]);
  };

  const builtin = list.filter((t) => t.builtin);
  const user = list.filter((t) => !t.builtin);
  const grid0 = h("div", { class: "tgrid" });
  grid0.append(card("빈 시트", "새 시트 하나를 추가합니다", ICON_BLANK, () => actions.blank()));
  body.append(grid0);
  const cats = [...new Set(builtin.map((t) => t.category || "기본 양식"))];
  for (const cat of cats) {
    const g = h("div", { class: "tgrid" });
    for (const t of builtin.filter((x) => (x.category || "기본 양식") === cat))
      g.append(card(t.name, t.description, cat === "보고서" ? ICON_REPORT : ICON_FORM, async () => actions.use(await load(t), t.name, t.id), moreFor(t)));
    body.append(h("div", { class: "gsec", text: `기본 양식 · ${cat}` }), g);
  }

  body.append(h("div", { class: "gsec", text: "내 템플릿" }));
  if (user.length) {
    const grid2 = h("div", { class: "tgrid" });
    for (const t of user)
      grid2.append(card(t.name, t.description || "사용자 템플릿", ICON_USER, async () => actions.use(await load(t), t.name, t.id), moreFor(t)));
    body.append(grid2);
  } else {
    body.append(
      h("p", {
        class: "hint",
        text: "아직 없습니다. 시트에 {{이름}} 같은 입력 항목을 넣고 [양식 → 현재 시트를 템플릿으로 저장]을 누르면 여기에 나타납니다. 엑셀에서 만든 양식(xlsx)을 열어 저장해도 됩니다.",
      }),
    );
  }
  dlg = modal("새로 만들기", body, [["닫기", () => {}]], { width: 760 });
}

// ---------- form spec (설계서) ----------

/** Shows which placeholder sits in which cell, its label on the form, default, and table columns. */
export async function showSpec(template: SheetData, name: string, templateKey: string, onSheet?: (s: SheetData) => void) {
  let info: TemplateInfo;
  try {
    info = await api.scanTemplate(template);
  } catch (e) {
    toast(errText(e));
    return;
  }
  const sample = await api.builtinSample(templateKey).catch(() => null);
  const k = (x: string) => x.replace(/\s+/g, "").toLowerCase();
  const exampleOf = (col: string) => {
    if (!sample) return "";
    const i = sample[0].findIndex((h2) => k(h2) === k(col));
    return i < 0 ? "" : sample[1]?.[i] ?? "";
  };
  const defText = (d: string) => (d === "오늘" || d === "today" ? "오늘 (생성한 날짜)" : d === "지금" || d === "now" ? "지금 (날짜·시각)" : d);
  const table = (heads: string[], rows: (string | Node)[][]) =>
    h(
      "table",
      { class: "spec" },
      h("thead", {}, h("tr", {}, ...heads.map((x) => h("th", { text: x })))),
      h("tbody", {}, ...rows.map((r) => h("tr", {}, ...r.map((c) => h("td", {}, c))))),
    );
  const code = (t: string) => h("code", { text: t });
  const body = h("div", { class: "spec-body" });
  const repeat = info.repeatRows.map((r) => `${r + 1}행`).join(", ");
  body.append(
    h("p", { class: "hint", text: `입력 항목 ${info.fields.length}개 · 표 열 ${info.columns.length}개 · 반복 행 ${repeat || "없음"}. 셀 위치는 양식 원본 기준입니다.` }),
    h("div", { class: "gsec", text: "1. 입력 항목 {{이름}} — 양식 작성 창에서 입력" }),
    info.fields.length
      ? table(
          ["항목 키", "양식 표기", "셀 위치", "기본값", "형태"],
          info.fields.map((f) => [code(`{{${f.name}}}`), f.label, f.cells.join(", "), defText(f.default), f.multiline ? "여러 줄" : "한 줄"]),
        )
      : h("p", { class: "hint", text: "없음" }),
    h("div", { class: "gsec", text: "2. 표 열 {{@열}} — 데이터의 같은 이름 열과 연결" }),
    info.columnSpecs.length
      ? table(
          ["항목 키", "양식 머리글", "셀 위치", "데이터 열 이름", "예시 값"],
          info.columnSpecs.map((c) => {
            const auto = ["#", "번호", "순번", "No", "no", "NO"].includes(c.name);
            return [code(`{{@${c.name}}}`), c.label, c.cell, auto ? "(자동 번호)" : c.name, auto ? "1, 2, 3 …" : exampleOf(c.name)];
          }),
        )
      : h("p", { class: "hint", text: "없음" }),
    h("p", {
      class: "hint",
      text: "데이터 첫 행의 열 이름이 '데이터 열 이름'과 같으면(띄어쓰기·대소문자 무시) 연결됩니다. 행마다 시트를 만들 때는 열 이름이 입력 항목 키와 같으면 그 값으로 채웁니다.",
    }),
  );
  const buttons: [string, () => unknown, boolean?][] = [["닫기", () => {}]];
  if (info.columnSpecs.length)
    buttons.unshift([
      "데이터 열 이름 복사",
      async () => {
        const cols = info.columns.filter((c) => !["#", "번호", "순번", "No", "no", "NO"].includes(c));
        await navigator.clipboard.writeText(toTSV([cols]));
        toast("열 이름을 복사했습니다. 엑셀 첫 행에 붙여넣어 데이터를 준비하세요.");
        return false;
      },
    ]);
  if (onSheet)
    buttons.push([
      "설계서를 시트로 만들기",
      async () => {
        try {
          onSheet(await api.templateSpec(name, template, sample));
        } catch (e) {
          toast(errText(e));
          return false;
        }
      },
      true,
    ]);
  modal(`양식 설계서 — ${name}`, body, buttons, { width: 860 });
}

// ---------- generate ----------

export interface GenerateResult {
  sheets: SheetData[];
}

/** The form for a template: fields, table data, options. Resolves with generated sheets. */
export async function showGenerate(template: SheetData, name: string, templateKey: string): Promise<SheetData[] | null> {
  let info: TemplateInfo;
  try {
    info = await api.scanTemplate(template);
  } catch (e) {
    toast(errText(e));
    return null;
  }
  const { today: d, now } = today();
  const saved = loadValues(templateKey);
  const body = h("div", { class: "gen" });
  const specLink = h("button", { class: "link-btn", type: "button", text: "양식 설계서 (항목 매핑) 보기" });
  specLink.addEventListener("click", () => showSpec(template, name, templateKey));
  const inputs = new Map<string, HTMLInputElement | HTMLTextAreaElement>();

  // Fields.
  const left = h("div", { class: "gen-fields" });
  left.append(specLink);
  if (info.fields.length) {
    left.append(h("div", { class: "gsec", text: "입력 항목" }));
    for (const f of info.fields) {
      const def = f.default === "오늘" || f.default === "today" ? d : f.default === "지금" || f.default === "now" ? now : f.default;
      const isAutoDate = f.default === "오늘" || f.default === "today" || f.default === "지금" || f.default === "now";
      const value = !isAutoDate && saved[f.name] !== undefined ? saved[f.name] : def;
      const inp = f.multiline
        ? h("textarea", { class: "inp", rows: 3, value })
        : h("input", { class: "inp", type: "text", value });
      inp.value = value;
      inputs.set(f.name, inp);
      const where = [f.label && f.label !== f.name ? `양식: ${f.label}` : "", f.cells.join(", ")].filter(Boolean).join(" · ");
      left.append(h("label", { class: "field" }, h("span", {}, f.name, h("em", { class: "where", text: where })), inp));
    }
  } else {
    left.append(h("p", { class: "hint", text: "이 양식에는 입력 항목({{이름}})이 없습니다." }));
  }
  body.append(left);

  // Table data.
  const right = h("div", { class: "gen-table" });
  const hasTable = info.columns.length > 0;
  const dataCols = info.columns.filter((c) => !["#", "번호", "순번", "No", "no", "NO"].includes(c));
  right.append(h("div", { class: "gsec", text: hasTable ? "표 데이터" : "여러 장 한꺼번에 만들기 (선택)" }));
  right.append(
    h("p", {
      class: "hint",
      text: hasTable
        ? "엑셀에서 표를 복사해 붙여넣거나 파일(xlsx·csv·json)을 불러오세요. 첫 행은 열 이름입니다. 행 수만큼 표가 늘어납니다."
        : "데이터를 넣고 '행마다 시트 만들기'를 켜면 행마다 한 장씩 만듭니다. 열 이름이 입력 항목 이름과 같으면 그 값으로 채웁니다.",
    }),
  );
  if (hasTable) {
    const chips = h("div", { class: "chips" });
    for (const c of dataCols) chips.append(h("span", { class: "chip", text: c }));
    const copyBtn = h("button", { class: "btn small", type: "button", text: "열 이름 복사" });
    copyBtn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(toTSV([dataCols]));
      toast("열 이름을 복사했습니다. 엑셀에 붙여넣고 아래에 행을 채운 뒤 다시 복사해 오세요.");
    });
    right.append(h("div", { class: "chip-row" }, chips, copyBtn));
  }
  const data = h("textarea", {
    class: "inp data",
    rows: 9,
    placeholder: hasTable ? `${dataCols.join("\t")}\n(엑셀에서 복사한 표를 붙여넣기)` : "이름\t부서\n홍길동\t인프라팀",
    spellcheck: false,
  });
  const preview = h("div", { class: "preview" });
  const fileBtn = h("button", { class: "btn small", type: "button", text: "파일 불러오기…" });
  const sampleBtn = h("button", { class: "btn small", type: "button", text: "예시 데이터", title: "이 양식의 예시 표 데이터를 넣어 봅니다" });
  const sample = await api.builtinSample(templateKey).catch(() => null);
  const minRows = h("input", { class: "inp num", type: "number", min: 0, max: 1000, value: hasTable ? 5 : 0 });
  let minTouched = false;
  minRows.addEventListener("input", () => (minTouched = true));
  const perRow = h("input", { type: "checkbox" });
  const nameCol = h("select", { class: "inp" });
  const perRowBox = h(
    "div",
    { class: "opt-row" },
    h("label", { class: "check" }, perRow, h("span", { text: "데이터 행마다 시트 만들기" })),
    h("label", { class: "inline" }, h("span", { text: "시트 이름 열" }), nameCol),
  );
  right.append(
    data,
    h("div", { class: "opt-row" }, fileBtn, sample ? sampleBtn : "", preview),
    hasTable ? h("div", { class: "opt-row" }, h("label", { class: "inline" }, h("span", { text: "표 최소 행 수" }), minRows), h("span", { class: "hint", text: "데이터가 적으면 빈 행으로 채움" })) : "",
    perRowBox,
  );
  body.append(right);

  let table: string[][] = [];
  let timer = 0;
  const refresh = async () => {
    const text = data.value;
    try {
      table = text.trim() ? await api.parseTable(text) : [];
    } catch (e) {
      table = [];
      preview.textContent = errText(e);
      preview.className = "preview bad";
      return;
    }
    const header = table[0] ?? [];
    const rows = Math.max(0, table.length - 1);
    const k = (s: string) => s.replace(/\s+/g, "").toLowerCase();
    if (!rows) {
      preview.textContent = text.trim() ? "열 이름(첫 행)만 있습니다." : "";
      preview.className = "preview";
    } else {
      const fieldNames = info.fields.map((f) => f.name);
      const targets = perRow.checked ? fieldNames : dataCols;
      const matched = header.filter((h2) => targets.some((c) => k(c) === k(h2)));
      const missing = targets.filter((c) => !header.some((h2) => k(h2) === k(c)));
      preview.className = matched.length ? "preview ok" : "preview bad";
      preview.textContent =
        `${rows}행 인식 · 일치하는 열 ${matched.length}개` + (missing.length && hasTable && !perRow.checked ? ` · 없는 열: ${missing.join(", ")}` : "");
      if (!minTouched && hasTable) minRows.value = "0";
    }
    const cur = nameCol.value;
    nameCol.replaceChildren(h("option", { value: "", text: "(번호)" }), ...header.map((c) => h("option", { value: c, text: c })));
    if (header.includes(cur)) nameCol.value = cur;
    perRowBox.classList.toggle("disabled", !rows);
    perRow.disabled = !rows;
    nameCol.disabled = !rows || !perRow.checked;
  };
  data.addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(refresh, 250);
  });
  perRow.addEventListener("change", refresh);
  fileBtn.addEventListener("click", async () => {
    const p = await openDialog({
      multiple: false,
      filters: [{ name: "표 데이터", extensions: ["xlsx", "csv", "tsv", "txt", "json"] }],
    });
    if (typeof p !== "string") return;
    try {
      const rows = await api.readTableFile(p);
      data.value = toTSV(rows);
      refresh();
    } catch (e) {
      toast(errText(e));
    }
  });
  sampleBtn.addEventListener("click", () => {
    if (!sample) return;
    data.value = toTSV(sample);
    refresh();
  });
  refresh();

  return new Promise((resolve) => {
    let done = false;
    modal(
      `양식 작성 — ${name}`,
      body,
      [
        ["취소", () => {}],
        [
          "만들기",
          async () => {
            const values: Record<string, string> = {};
            for (const [k, el] of inputs) values[k] = el.value;
            if (data.value.trim()) await refresh();
            saveValues(templateKey, values, info);
            try {
              const sheets = await api.generate({
                template,
                name,
                values,
                table,
                minRows: Math.max(0, Number(minRows.value) || 0),
                perRow: perRow.checked && table.length > 1,
                nameColumn: nameCol.value || null,
                today: d,
                now,
              });
              done = true;
              resolve(sheets);
            } catch (e) {
              toast(errText(e));
              return false;
            }
          },
          true,
        ],
      ],
      { width: 900, onClose: () => { if (!done) resolve(null); } },
    );
  });
}

function loadValues(key: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(`values:${key}`) ?? "{}");
  } catch {
    return {};
  }
}

/** Remember typed values (name, team, ...) for next time; not dates. */
function saveValues(key: string, values: Record<string, string>, info: TemplateInfo) {
  const keep: Record<string, string> = {};
  for (const f of info.fields) {
    if (["오늘", "today", "지금", "now"].includes(f.default)) continue;
    if (values[f.name]) keep[f.name] = values[f.name];
  }
  localStorage.setItem(`values:${key}`, JSON.stringify(keep));
}

// ---------- save as template ----------

export async function showSaveTemplate(sheet: SheetData, existing?: { id: string; name: string; description: string }) {
  let info: TemplateInfo;
  try {
    info = await api.scanTemplate(sheet);
  } catch (e) {
    toast(errText(e));
    return;
  }
  const list = await api.listTemplates().catch(() => [] as TemplateEntry[]);
  const name = h("input", { class: "inp", type: "text", value: existing?.name ?? sheet.name });
  const desc = h("input", { class: "inp", type: "text", value: existing?.description ?? "" });
  const summary = h("div", { class: "summary" });
  if (!info.fields.length && !info.columns.length) {
    summary.append(
      h("p", { class: "warn", text: "이 시트에는 입력 항목이 없습니다. 그대로 저장하면 같은 내용의 시트를 복제하는 템플릿이 됩니다." }),
    );
  } else {
    if (info.fields.length)
      summary.append(h("p", {}, h("b", { text: `입력 항목 ${info.fields.length}개: ` }), info.fields.map((f) => f.name).join(", ")));
    if (info.columns.length)
      summary.append(h("p", {}, h("b", { text: `반복 표 열 ${info.columns.length}개: ` }), info.columns.join(", ")));
  }
  const syntax = h(
    "details",
    { class: "syntax" },
    h("summary", { text: "입력 항목 쓰는 법" }),
    h("ul", {},
      h("li", { html: "<code>{{신청자}}</code> 양식을 만들 때 입력받는 칸" }),
      h("li", { html: "<code>{{신청일|오늘}}</code> 기본값 (<code>오늘</code>, <code>지금</code>은 날짜·시각)" }),
      h("li", { html: "<code>{{@서버명}}</code> 표의 열: 이 행이 데이터 행 수만큼 반복됨" }),
      h("li", { html: "<code>{{@#}}</code> 반복 행의 번호 1, 2, 3…" }),
    ),
  );
  const body = h(
    "div",
    { class: "form" },
    h("label", { class: "field" }, h("span", { text: "템플릿 이름" }), name),
    h("label", { class: "field" }, h("span", { text: "설명 (선택)" }), desc),
    summary,
    syntax,
  );
  modal("템플릿으로 저장", body, [
    ["취소", () => {}],
    [
      "저장",
      async () => {
        const n = name.value.trim();
        if (!n) {
          toast("템플릿 이름을 입력하세요.");
          return false;
        }
        let id = existing?.id ?? null;
        const same = list.find((t) => !t.builtin && t.name === n && t.id !== id);
        if (same) {
          if (!(await confirmBox("같은 이름", `'${n}' 템플릿이 이미 있습니다. 바꿀까요?`, "바꾸기"))) return false;
          id = same.id;
        }
        try {
          await api.saveTemplate(id, n, desc.value.trim(), { ...sheet, name: n });
          toast(`템플릿 '${n}'을 저장했습니다. [새로 만들기]에서 쓸 수 있습니다.`);
        } catch (e) {
          toast(errText(e));
          return false;
        }
      },
      true,
    ],
  ], { width: 520 });
}

const ICON_BLANK = `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M12 9v6M9 12h6"/></svg>`;
const ICON_FORM = `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>`;
const ICON_REPORT = `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 17v-3M12 17v-6M16 17v-8"/></svg>`;
const ICON_USER = `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h4"/><circle cx="16" cy="16" r="2.5"/></svg>`;
