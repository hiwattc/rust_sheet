# RustSheet

엑셀 호환 시트 편집기 + 양식 자동 생성. Tauri v2 + Rust + Vite/TypeScript(vanilla, 캔버스 그리드). 참고 프로젝트: ../rust_ssh_term.

## 구조
- `src-tauri/src/model.rs` 프론트와 공유하는 JSON 모델 (크기 px, 글꼴 pt, 병합 영역은 왼쪽 위 셀 서식 사용)
- `xlsx_read.rs` 직접 만든 OOXML 파서(그림 포함) / `xlsx_write.rs` rust_xlsxwriter / `csvio.rs` / `template.rs` / `builtin.rs`
- `sheet_ops.rs` JSON ops 일괄 편집 + 읽기 뷰 (MCP 공용) / `bridge.rs` 앱 ↔ rustsheet-mcp 로컬 연결 / `bin/mcp.rs` MCP 서버(stdio) / `bin/cli.rs`
- `src/grid.ts` 캔버스 그리드(편집·IME·클립보드·그림), `src/paste-html.ts` 엑셀·시트·Numbers HTML 붙여넣기, `src/mcp.ts` 브리지 응답, `src/model.ts` 시트·실행 취소, `src/ops.ts` 서식 명령, `src/templates-ui.ts`

## 규칙
- 폐쇄망 배포: CDN·외부 리소스 금지. Windows 전용 코드 금지.
- 에러는 `AppError { user_message(한국어), detail }`.
- 확인: `cd src-tauri && cargo clippy --all-targets && cargo test --lib`, `npx tsc --noEmit`, `npx vite build && node scripts/{selection,paste,image}-test.mjs`
