# RustSheet

[![CI](https://github.com/hiwattc/rust_sheet/actions/workflows/ci.yml/badge.svg)](https://github.com/hiwattc/rust_sheet/actions/workflows/ci.yml)

엑셀(xlsx)과 주고받는 가벼운 시트 편집기. 신청서·보고서 양식을 **자동 생성**해서 엑셀로 내보내는 데 집중했습니다.
계산식은 없습니다(엑셀 파일의 수식은 계산된 값으로 읽음).

- **Rust + Tauri v2** 데스크톱 앱 (Windows / macOS), 프론트는 Vite + TypeScript(바닐라) + 캔버스 그리드
- xlsx **가져오기**: 값, 글꼴(굵게·기울임·밑줄·크기·색), 채우기, 테두리, 맞춤, 줄 바꿈, 병합, 열 너비·행 높이, 틀 고정, 인쇄 설정, 날짜 → `YYYY-MM-DD`
- xlsx **내보내기**: 위 서식 그대로 + A4 인쇄 설정(가로·한 페이지 너비·가운데). 숫자처럼 보이는 값은 숫자로(`007`, 전화번호, IP는 문자 유지)
- CSV/TSV 열기·내보내기 (UTF-8 BOM, CP949 CSV 자동 인식)
- 엑셀과 복사·붙여넣기(TSV + HTML), 앱 안에서는 서식·병합까지 복사
- 한글 IME 입력, 실행 취소, 행·열 삽입/삭제, 찾기/바꾸기, 시트 탭, 열 너비 자동 맞춤

## 설치

[Releases](https://github.com/hiwattc/rust_sheet/releases)에서 받습니다.

- **Windows**: `RustSheet_<버전>_x64-setup.exe`. 관리자 권한 없이 현재 사용자에게 설치됩니다. WebView2가 없는 PC는 설치 중에 내려받습니다(Windows 10/11 대부분은 이미 있음).
- **macOS**: Apple Silicon은 `_aarch64.dmg`, Intel은 `_x64.dmg`. 서명하지 않은 앱이라 처음 실행할 때 오른쪽 클릭 → **열기**를 하거나 `xattr -dr com.apple.quarantine /Applications/RustSheet.app`을 실행합니다.

설치 파일은 GitHub Actions(`.github/workflows/release.yml`)가 `v*` 태그를 올릴 때 만들어 릴리즈에 붙입니다. push할 때마다 `ci.yml`이 Windows·macOS에서 clippy와 테스트를 돌립니다.

```sh
# 새 버전 릴리즈: package.json · src-tauri/Cargo.toml · tauri.conf.json의 version을 올린 뒤
git tag v0.1.2 && git push origin v0.1.2
```

## 양식 자동 생성

아무 시트나 템플릿이 됩니다. 셀에 입력 항목을 넣고 **양식 → 현재 시트를 템플릿으로 저장**.

| 표기 | 의미 |
|---|---|
| `{{신청자}}` | 생성할 때 입력받는 칸 (글자와 섞어 써도 됨) |
| `{{신청일\|오늘}}` | 기본값. `오늘`·`지금` = 날짜·시각 |
| `{{@서버명}}` | 표 열. 이 행이 데이터 행 수만큼 반복 (병합·높이·서식 유지) |
| `{{@#}}` | 반복 행 번호 |

데이터는 엑셀에서 복사해 붙여넣거나 xlsx·csv·json 파일에서 불러옵니다. **데이터 행마다 시트 만들기**를 켜면
행마다 한 장(예: 사람별 권한 신청서)을 만듭니다.

기본 양식 15종 (양식 작성 창의 **예시 데이터** 버튼, `rustsheet-cli sample <id>`로 예시 표 데이터):

- 신청서: 서버 자원 · 계정·권한 · 방화벽 정책 · 변경 작업 계획서 · 배포 요청서 · 도메인·인증서 · 백업·복구 · 서버 반납·폐기 · SW·HW 구매 요청서
- 보고서: 주간 업무 보고 · 서버 점검 결과 · 장애 보고서 · 월간 운영 보고서
- 관리·기타: 서버 자산 현황표 · 회의록

### Claude Code로 작성 (MCP)

`rustsheet-mcp`(앱과 함께 설치됨)를 Claude Code에 한 번 등록하면, Claude가 엑셀 파일을 만들고 고치거나 **지금 앱에 열린 문서를 화면에서 바로 편집**합니다. 앱 메뉴 **아키텍처 → Claude Code 연결 (MCP)**에서 등록 명령을 복사할 수 있습니다.

```sh
claude mcp add rustsheet -s user -- /Applications/RustSheet.app/Contents/MacOS/rustsheet-mcp
```

| 도구 | 하는 일 |
|---|---|
| `app_status` · `app_read` · `app_edit` · `app_save` · `open_in_app` | 열린 문서 상태·값 읽기(선택 영역 포함), 편집(시트마다 Ctrl+Z 한 번으로 되돌림), 저장, 파일 열기 |
| `app_screenshot` | 열린 문서의 한 범위를 PNG로(행·열 머리글 포함). 화면·선택은 건드리지 않고 화면 밖에서 그림 — Claude가 결과를 눈으로 확인 |
| `read_workbook` · `create_workbook` · `edit_workbook` · `convert_file` | 앱 없이 xlsx/csv 읽기·만들기·고치기·변환 |
| `list_templates` · `template_fields` · `generate_from_template` | 기본 양식 15종·내 템플릿으로 생성 (파일로 저장 또는 앱에 시트 추가) |

**켜기·끄기**: 메뉴 **설정 → Claude Code 연결 허용**(또는 하단 상태 표시줄의 `● Claude 연결` 버튼)으로 앱 연결을 바로 켜고 끕니다. 설정은 저장되어 다음 실행에도 유지됩니다. 끄면 Claude가 열린 문서를 읽거나 고칠 수 없고 `app_*` 도구는 꺼져 있다는 안내를 돌려받습니다. 파일 도구는 앱과 상관없이 동작하며, Claude Code에서 완전히 빼려면 `claude mcp remove rustsheet -s user`. Windows 경로 예: `claude mcp add rustsheet -s user -- "%LOCALAPPDATA%\RustSheet\rustsheet-mcp.exe"` (앱 메뉴의 안내 창이 실제 경로를 보여 줍니다).

**그리기 op** — 셀로 그리므로 엑셀에서도 그대로 보이고 손으로 고칠 수 있습니다.

- `box`: 병합 + 글자 + 채우기 + 테두리 상자 (`{"op":"box","range":"B3:H5","text":"fw-01","fill":"#FF8F8F"}`)
- `line`: 셀 경계 위의 선. 점 `F9`는 F9 셀의 왼쪽 아래 모서리 (`{"op":"line","path":["F9","F12","M12"],"style":"double"}`)
- `rack`: 장비 대장에서 랙 실장도(42U, 앞면)를 그림. 구분으로 색, 상태로 글자색, 범례 포함. 같은 자리를 지우고 다시 그리므로 대장이 바뀌면 같은 op를 다시 보내면 됩니다.
  `{"op":"rack","at":"B4","source":{"sheet":"장비 대장","range":"A4:Q40"},"perRow":4}`

**큰 편집**은 스크립트로 JSON 파일을 만들어 `ops_file`로 넘깁니다 (`app_edit` · `create_workbook` · `edit_workbook`).

편집은 ops 목록 하나로 여러 작업을 한 번에 보냅니다 (`set`, `table`, `style`, `merge`, `width`/`height`, 행·열 삽입·삭제, `freeze`, `print`, `image`, 시트 추가·복사·이름 변경 등 — 전체 목록은 도구 설명에 있음). 예: 머리글 서식·테두리·열 너비까지 표 하나를 `{"op":"table","at":"A3","rows":[...]}` 한 줄로. 앱과는 127.0.0.1의 임의 포트와 토큰(앱 데이터 폴더 `mcp-bridge.json`, 본인만 읽기)으로만 연결하고 외부 네트워크는 쓰지 않습니다. 한 번 호출에 수 ms.

### 그림 (화면 캡처 붙여넣기)

화면을 캡처해 클립보드에 복사한 뒤(macOS ⌘⇧⌃4, Windows Win+Shift+S) 셀을 선택하고 붙여넣으면 그 셀에 그림이 들어갑니다. 그림 파일은 끌어다 놓거나 **삽입 → 그림**으로 넣습니다. 끌어서 이동, 모서리로 크기 조절(Shift: 비율 해제), 방향키로 미세 이동, Delete로 삭제, 복사·붙여넣기로 복제, 오른쪽 클릭으로 원래 크기·앞뒤 순서. xlsx로 저장하면 엑셀에서도 같은 위치·크기로 보이고, 엑셀 파일의 그림도 읽어 옵니다.

### 엑셀에서 서식 그대로 붙여넣기

엑셀·구글 시트·Apple Numbers·LibreOffice에서 복사한 범위를 붙여넣으면 클립보드의 HTML을 읽어 글꼴·크기·굵게/기울임/밑줄·글자색·채우기·맞춤·줄 바꿈·테두리(굵기·점선·이중선·색)·병합·표시 형식(#,##0, 0.0%, 텍스트 등)·열 너비·행 높이를 가져옵니다. 숫자는 원래 값(1,234 → 1234 + 형식)으로 저장되고, 이미 너비를 정한 열은 바뀌지 않습니다. 붙여넣은 뒤 알림의 **값만 붙여넣기**를 누르면 이 시트의 서식을 유지하고 값만 남깁니다. 반대로 이 앱에서 복사해 엑셀에 붙여넣을 때도 표시 형식·글꼴·줄 바꿈·열 너비가 함께 갑니다. 테스트: `node scripts/paste-test.mjs`, `node scripts/image-test.mjs`, `node scripts/selection-test.mjs`

### 아키텍처 메뉴

메뉴 **아키텍처**에서 앱 구성도(화면 · Rust 코어 · 파일 계층, CLI, 양식 생성 흐름), 활용한 오픈소스(버전·라이선스·용도), 설계 철학 8가지를 볼 수 있습니다. 내용은 `src/about.ts`에 있습니다.

### 양식 설계서 (항목 매핑)

각 양식의 입력 항목·표 열이 어느 셀에 있고 양식에서 어떤 이름(라벨)인지, 기본값, 데이터 열 이름, 예시 값을 표로 봅니다.

- 새로 만들기 → 양식 카드 `⋯` → **양식 설계서 (항목 매핑) 보기** (→ *설계서를 시트로 만들기*로 엑셀 저장 가능)
- 양식 작성 창 왼쪽 위 **양식 설계서 보기**, 각 입력 칸 옆에 양식 표기·셀 위치 표시
- 양식 → **현재 시트 양식 설계서** (직접 만든 양식)
- `rustsheet-cli fields <id>` / `rustsheet-cli spec <id> -o 설계서.xlsx`

### 스크립트로 생성 (rustsheet-cli)

```sh
rustsheet-cli list
rustsheet-cli fields server-resource
rustsheet-cli generate server-resource -o 신청서.xlsx --data servers.csv --set 신청자=홍길동 --set 부서=인프라팀
rustsheet-cli generate access-request -o 권한.xlsx --data users.xlsx --per-row --name-column 신청자
rustsheet-cli generate 내양식.xlsx -o out.xlsx --values values.json     # 엑셀에서 만든 양식도 템플릿으로
rustsheet-cli convert in.csv out.xlsx
```

## 개발

```sh
npm install
npm run tauri dev          # 개발 실행
npm run tauri build        # 설치 파일 (macOS: .app/.dmg, Windows: NSIS .exe)
cd src-tauri && cargo clippy --all-targets && cargo test --lib
npx tsc --noEmit
# 화면 점검(헤드리스 Chrome, 백엔드 모의): 
(cd src-tauri && cargo run -q --example dump > ../scripts/fixtures.json) && npx vite build && node scripts/screenshots.mjs
```

Windows 설치 파일은 Windows에서 `npm run tauri build`로 만듭니다(WebView2 부트스트래퍼 포함).
사용자 템플릿은 앱 데이터 폴더의 `templates/*.json`에 저장됩니다.
