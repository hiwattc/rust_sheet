// [아키텍처] menu: app structure diagram, open-source components, design philosophy.

import { h, modal } from "./ui";

export type ArchTab = "diagram" | "oss" | "philosophy";

// ---------- diagram ----------

function mod(name: string, desc: string, cls = "") {
  return h("div", { class: `ar-mod ${cls}` }, h("div", { class: "ar-name", text: name }), h("div", { class: "ar-desc", text: desc }));
}

function layer(title: string, sub: string, cls: string, ...mods: HTMLElement[]) {
  return h(
    "div",
    { class: `ar-layer ${cls}` },
    h("div", { class: "ar-ltitle" }, h("b", { text: title }), h("span", { text: sub })),
    h("div", { class: "ar-mods" }, ...mods),
  );
}

function arrow(text: string) {
  return h("div", { class: "ar-arrow" }, h("span", { class: "ar-line" }), h("span", { class: "ar-atext", text }), h("span", { class: "ar-line" }));
}

function diagram(): HTMLElement {
  const ui = layer(
    "화면 (WebView)",
    "TypeScript · Vite · Windows WebView2 / macOS WKWebView",
    "l-ui",
    mod("main.ts", "앱 셸: 메뉴·툴바·수식 입력줄·시트 탭·열기/저장·단축키"),
    mod("grid.ts", "캔버스 그리드: 보이는 칸만 그리기, 선택·편집, 한글 IME, 복사·붙여넣기"),
    mod("model.ts", "시트 모델: 셀·서식·병합·크기, 실행 취소 스냅샷, 행·열 삽입/삭제"),
    mod("ops.ts", "서식 명령: 글꼴·색·맞춤·테두리·병합·표시 형식"),
    mod("templates-ui.ts", "양식 갤러리·양식 작성(자동 생성)·설계서·템플릿 저장"),
    mod("format.ts · clipboard.ts", "숫자 표시 형식, 엑셀 TSV/HTML 클립보드"),
  );
  const core = layer(
    "코어 (Rust)",
    "Tauri v2 명령 · 단위 테스트",
    "l-core",
    mod("commands.rs", "IPC 입구: 열기·저장·표 읽기·템플릿 목록/저장/삭제·생성·설계서"),
    mod("xlsx_read.rs", "xlsx 가져오기: zip + roxmltree로 OOXML 직접 해석 (서식·병합·크기·테마 색·날짜)"),
    mod("xlsx_write.rs", "xlsx 내보내기: rust_xlsxwriter (서식·병합·틀 고정·A4 인쇄 설정)"),
    mod("csvio.rs", "CSV·TSV·JSON 표: UTF-8 / CP949 자동 판별, 엑셀 호환 BOM"),
    mod("template.rs", "양식 엔진: {{항목}} · {{@열}} 반복 행 · 기본값 · 행마다 시트"),
    mod("builtin.rs", "기본 양식 15종 · 예시 데이터 · 양식 설계서 생성"),
    mod("sheet_ops.rs · bridge.rs", "JSON ops 일괄 편집·읽기 뷰 / 앱 ↔ MCP 로컬 연결 (토큰)"),
    mod("model.rs", "공유 데이터 모델 (JSON, 프론트와 같은 구조, 그림 포함)", "wide"),
  );
  const os = layer(
    "운영체제 · 파일",
    "로컬 전용 · 네트워크 사용 없음",
    "l-os",
    mod(".xlsx · .csv", "사용자 문서 (엑셀과 그대로 주고받음)"),
    mod("templates/*.json", "내 템플릿 (앱 데이터 폴더)"),
    mod("파일 대화상자", "tauri-plugin-dialog"),
    mod("폴더 열기", "tauri-plugin-opener (탐색기·Finder)"),
  );
  const cli = h(
    "div",
    { class: "ar-side" },
    h("div", { class: "ar-ltitle" }, h("b", { text: "rustsheet-cli · rustsheet-mcp" }), h("span", { text: "화면 없는 입구" })),
    h("p", { text: "같은 Rust 코어(template · builtin · sheet_ops · xlsx_read/write · csvio)를 직접 호출합니다." }),
    h("code", { text: "generate · fields · spec · sample · convert" }),
    h("p", { class: "ar-small", text: "CLI: 배치·스케줄러에서 데이터 → 양식 → xlsx" }),
    h("p", { class: "ar-small", text: "MCP: Claude Code가 xlsx를 만들고, 127.0.0.1 브리지로 열린 문서를 실시간 편집" }),
  );
  const flow = h(
    "div",
    { class: "ar-flow" },
    h("div", { class: "ar-ftitle", text: "양식 자동 생성 흐름" }),
    h(
      "div",
      { class: "ar-steps" },
      ...[
        ["양식 시트", "기본 양식 · 내 템플릿 · 엑셀에서 만든 xlsx"],
        ["입력값 + 표 데이터", "양식 작성 창 · 엑셀 복사 · CSV · JSON"],
        ["template::generate", "반복 행 늘리기 → 병합·높이 복제 → 항목 치환"],
        ["새 시트", "그리드에서 확인·수정"],
        [".xlsx 저장", "서식·인쇄 설정 그대로"],
      ].flatMap(([a, b], i) => [
        ...(i ? [h("span", { class: "ar-chev", text: "→" })] : []),
        h("div", { class: "ar-step" }, h("b", { text: a }), h("span", { text: b })),
      ]),
    ),
  );
  return h(
    "div",
    { class: "ar-diagram" },
    h("div", { class: "ar-main" }, ui, arrow("Tauri IPC · invoke(JSON)"), core, arrow("std::fs · 플러그인"), os),
    cli,
    flow,
  );
}

// ---------- open source ----------

const OSS: [string, string, string, string][] = [
  // name, version, license, role
  ["Rust", "1.99 (Edition 2024)", "MIT / Apache-2.0", "백엔드·CLI 언어"],
  ["Tauri", "2.13", "MIT / Apache-2.0", "데스크톱 앱 틀: 창, IPC, 번들(Windows NSIS · macOS app/dmg)"],
  ["tao · wry", "0.38 · 0.58", "MIT / Apache-2.0", "Tauri의 창 관리 · WebView 연결 (WebView2 / WKWebView)"],
  ["tauri-plugin-dialog", "2.9", "MIT / Apache-2.0", "파일 열기·저장 대화상자"],
  ["tauri-plugin-opener", "2.7", "MIT / Apache-2.0", "저장한 파일의 폴더 열기"],
  ["rust_xlsxwriter", "0.105", "MIT / Apache-2.0", "xlsx 쓰기: 서식·병합·열 너비·틀 고정·인쇄 설정"],
  ["zip", "2.6", "MIT", "xlsx(zip) 압축 풀기"],
  ["roxmltree", "0.21", "MIT / Apache-2.0", "xlsx 안의 XML(시트·스타일·공유 문자열·테마) 읽기"],
  ["csv", "1.4", "Unlicense / MIT", "CSV·TSV 읽기·쓰기"],
  ["encoding_rs", "0.8", "MIT / Apache-2.0 · BSD-3", "CP949(EUC-KR)·UTF-16 CSV 해석"],
  ["serde · serde_json", "1.0", "MIT / Apache-2.0", "프론트 ↔ Rust 데이터 직렬화, 템플릿 저장"],
  ["time", "0.3", "MIT / Apache-2.0", "엑셀 날짜 일련번호 변환, CLI의 오늘 날짜"],
  ["thiserror · tracing", "2.0 · 0.1", "MIT / Apache-2.0 · MIT", "오류 타입, 로그"],
  ["TypeScript", "5.9", "Apache-2.0", "화면 코드 (프레임워크 없이 순수 DOM + Canvas)"],
  ["Vite", "7.3", "MIT", "프론트 빌드·개발 서버"],
  ["@tauri-apps/api · plugin-*", "2.x", "MIT / Apache-2.0", "프론트에서 Rust 명령·창·대화상자 호출"],
  ["puppeteer-core (개발용)", "25", "Apache-2.0", "헤드리스 Chrome 화면 점검·선택 회귀 테스트"],
];

function oss(): HTMLElement {
  const t = h(
    "table",
    { class: "spec oss" },
    h("thead", {}, h("tr", {}, ...["구성 요소", "버전", "라이선스", "용도"].map((x) => h("th", { text: x })))),
    h("tbody", {}, ...OSS.map((r) => h("tr", {}, ...r.map((c, i) => h("td", { class: i === 0 ? "nm" : "", text: c }))))),
  );
  return h(
    "div",
    {},
    h("p", { class: "hint", text: "모두 상용 사용이 가능한 허용형 라이선스입니다 (MIT · Apache-2.0 · BSD · Unlicense). 실행에 필요한 웹 엔진은 OS에 들어 있는 것을 씁니다 (Windows WebView2, macOS WKWebView)." }),
    t,
    h("p", { class: "hint", text: "쓰지 않은 것: 스프레드시트 UI 라이브러리, React 같은 UI 프레임워크, 외부 폰트·CDN. 그리드와 xlsx 읽기는 이 앱에 맞게 직접 만들었습니다." }),
  );
}

// ---------- philosophy ----------

const PRINCIPLES: [string, string, string][] = [
  ["엑셀이 정본", "별도 저장 형식이 없습니다.", "문서는 처음부터 .xlsx로 저장하고, 엑셀에서 연 파일의 서식·병합·열 너비·인쇄 설정을 그대로 되돌려 보냅니다. 결재·제출은 결국 엑셀로 하기 때문입니다."],
  ["계산 대신 양식", "수식 엔진을 넣지 않았습니다.", "신청서·보고서는 계산보다 '정해진 모양에 값을 빠짐없이 채우는 일'이 핵심입니다. 엑셀 파일의 수식은 계산된 값으로 읽어 보여 줍니다."],
  ["아무 시트나 템플릿", "양식 디자이너가 따로 없습니다.", "셀에 {{신청자}}, 표 행에 {{@서버명}}만 쓰면 양식이 됩니다. 엑셀에서 꾸민 기존 양식을 그대로 가져와 쓸 수 있고, 설계서로 어느 셀이 어떤 항목인지 확인합니다."],
  ["같은 엔진, 두 입구", "화면과 CLI가 같은 Rust 코어를 씁니다.", "사람은 앱에서 붙여넣어 만들고, 반복 업무는 rustsheet-cli로 스크립트·스케줄러에서 같은 결과를 만듭니다."],
  ["데이터는 Rust, 화면은 웹", "무거운 일은 Rust, 보이는 일은 캔버스.", "파일 해석·생성·양식 치환은 Rust에서 빠르고 안전하게, 편집 화면은 보이는 칸만 캔버스에 그려 큰 시트도 가볍게 다룹니다."],
  ["폐쇄망·가벼움", "네트워크를 쓰지 않습니다.", "CDN·외부 폰트·원격 서비스가 없고, OS의 WebView를 써서 설치 파일이 작습니다. 사내 PC에서 그대로 동작합니다."],
  ["실수를 막는 기본값", "값이 바뀌지 않게 저장합니다.", "007, 전화번호, IP는 문자로, 숫자는 숫자로 저장하고, 병합으로 값이 지워질 때·저장 안 한 채 닫을 때 먼저 묻습니다. 모든 편집은 실행 취소할 수 있습니다."],
  ["검증 가능한 설계", "테스트로 확인합니다.", "xlsx 왕복·양식 생성·기본 양식 15종은 Rust 단위 테스트로, 선택·병합·채우기는 실제 마우스 동작을 재현하는 헤드리스 브라우저 테스트로 확인합니다."],
];

function philosophy(): HTMLElement {
  return h(
    "div",
    { class: "ph-grid" },
    ...PRINCIPLES.map(([t, lead, body], i) =>
      h(
        "div",
        { class: "ph" },
        h("div", { class: "ph-no", text: String(i + 1).padStart(2, "0") }),
        h("div", {}, h("div", { class: "ph-title", text: t }), h("div", { class: "ph-lead", text: lead }), h("p", { text: body })),
      ),
    ),
  );
}

// ---------- dialog ----------

export function showArchitecture(tab: ArchTab = "diagram") {
  const tabs: [ArchTab, string, () => HTMLElement][] = [
    ["diagram", "앱 구성도", diagram],
    ["oss", "활용한 오픈소스", oss],
    ["philosophy", "설계 철학", philosophy],
  ];
  const bar = h("div", { class: "ar-tabs", role: "tablist" });
  const pane = h("div", { class: "ar-pane" });
  const show = (id: ArchTab) => {
    bar.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.id === id));
    pane.replaceChildren(tabs.find((t) => t[0] === id)![2]());
  };
  for (const [id, label] of tabs) {
    const b = h("button", { type: "button", role: "tab", text: label });
    b.dataset.id = id;
    b.addEventListener("click", () => show(id));
    bar.append(b);
  }
  show(tab);
  modal("아키텍처 — RustSheet", h("div", { class: "arch" }, bar, pane), [["닫기", () => {}, true]], { width: 1040 });
}
