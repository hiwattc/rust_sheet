//! Built-in form / report templates (Korean office style: title, approval box, label-value grid,
//! repeated table rows, notes box).

use crate::model::{Border, Cell, PrintSetup, Range, Sheet, Size, Style};

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    /// 신청서 | 보고서 | 관리·기타 (gallery groups)
    pub category: &'static str,
}

const fn info(id: &'static str, name: &'static str, category: &'static str, description: &'static str) -> BuiltinInfo {
    BuiltinInfo { id, name, description, category }
}

pub const LIST: &[BuiltinInfo] = &[
    info("server-resource", "서버 자원 신청서", "신청서", "서버(VM) 신규·증설 신청. 서버마다 CPU·메모리·디스크·IP 목록"),
    info("access-request", "계정·권한 신청서", "신청서", "서버·DB·시스템 계정 발급과 권한 신청. 대상별 계정·권한·기간"),
    info("firewall-request", "방화벽 정책 신청서", "신청서", "출발지·목적지 IP, 포트, 프로토콜 목록"),
    info("change-request", "변경 작업 계획서", "신청서", "작업 일시·영향, 단계별 작업 절차, 원복 계획, 사후 점검"),
    info("deploy-request", "배포 요청서", "신청서", "대상 서버별 모듈·버전·배포 경로, 변경 내용, 배포 후 확인"),
    info("dns-cert-request", "도메인·인증서 신청서", "신청서", "도메인별 DNS 레코드·값·TTL, 인증서 발급 여부"),
    info("backup-restore", "백업·복구 요청서", "신청서", "서버·경로(DB)별 복구 시점과 복구 위치"),
    info("server-decommission", "서버 반납·폐기 신청서", "신청서", "반납·폐기 서버 목록, 데이터 처리 방법, 확인 서약"),
    info("purchase-request", "SW·HW 구매 요청서", "신청서", "품목·사양·수량·단가·금액, 공급사, 구매 사유"),
    info("weekly-report", "주간 업무 보고", "보고서", "업무별 진행 내용·진행률, 이슈, 다음 주 계획"),
    info("server-check", "서버 점검 결과 보고서", "보고서", "서버별 CPU·메모리·디스크 사용률, 서비스 상태, 조치 사항"),
    info("incident-report", "장애 보고서", "보고서", "장애 개요·등급·영향, 시간순 조치 경과, 원인, 재발 방지 대책"),
    info("monthly-report", "월간 운영 보고서", "보고서", "운영 지표(목표·실적·달성률), 장애·이슈, 주요 작업, 다음 달 계획"),
    info("asset-inventory", "서버 자산 현황표", "관리·기타", "자산번호·서버명·IP·사양·위치·담당자 목록 (틀 고정)"),
    info("meeting-minutes", "회의록", "관리·기타", "회의 정보, 안건, 논의 내용, 결정 사항, 실행 항목(담당·기한)"),
];

pub fn get(id: &str) -> Option<Sheet> {
    Some(match id {
        "server-resource" => server_resource(),
        "access-request" => access_request(),
        "firewall-request" => firewall_request(),
        "weekly-report" => weekly_report(),
        "server-check" => server_check(),
        "change-request" => change_request(),
        "deploy-request" => deploy_request(),
        "dns-cert-request" => dns_cert_request(),
        "backup-restore" => backup_restore(),
        "server-decommission" => server_decommission(),
        "purchase-request" => purchase_request(),
        "incident-report" => incident_report(),
        "monthly-report" => monthly_report(),
        "asset-inventory" => asset_inventory(),
        "meeting-minutes" => meeting_minutes(),
        _ => return None,
    })
}

/// Example table data (CSV, first row = column names) for trying a built-in form.
pub fn sample(id: &str) -> Option<&'static str> {
    Some(match id {
        "server-resource" => "서버명,환경,OS,CPU,메모리,디스크,IP,비고
mes-was01,운영,RHEL 9.4,8,32,200,10.10.1.11,WAS (Tomcat)
mes-was02,운영,RHEL 9.4,8,32,200,10.10.1.12,WAS (Tomcat)
mes-db01,운영,Rocky 9.4,16,128,2000,10.10.2.21,PostgreSQL 16",
        "access-request" => "시스템,서버,계정,권한,접근유형,사용기간,사유
MES,mes-was01,hong,sudo (tomcat),SSH,2026-12-31,WAS 배포·로그 확인
MES,mes-db01,hong_ro,SELECT,DB,2026-12-31,데이터 조회
그룹웨어,gw-web01,hong,read,웹 관리자,2026-06-30,설정 확인",
        "firewall-request" => "출발지IP,출발지설명,목적지IP,목적지설명,포트,프로토콜,사용기간,비고
10.10.1.11,MES WAS01,10.10.2.21,MES DB,5432,TCP,상시,
10.10.1.12,MES WAS02,10.10.2.21,MES DB,5432,TCP,상시,
10.30.0.0/24,사무망,10.10.1.10,MES L4 VIP,443,TCP,상시,사용자 접속",
        "change-request" => "시각,작업내용,담당,확인
22:00,서비스 점검 공지 게시 및 L4에서 WAS01 제외,홍길동,
22:10,WAS01 Tomcat 중지 및 패치 적용,홍길동,
22:30,WAS01 기동·헬스 체크 후 L4 투입,홍길동,
22:40,WAS02 동일 작업 반복,김철수,
23:10,전체 서비스 점검 및 공지 종료,홍길동,",
        "deploy-request" => "서버,모듈,버전,경로,비고
mes-was01,mes-api.war,2.4.1,/app/tomcat/webapps,
mes-was02,mes-api.war,2.4.1,/app/tomcat/webapps,
mes-batch01,mes-batch.jar,1.8.0,/app/batch/lib,배치 재기동 필요",
        "dns-cert-request" => "도메인,유형,값,인증서,TTL,용도,비고
mes.example.co.kr,A,10.10.1.10,필요,300,MES 사용자 접속,
api.mes.example.co.kr,CNAME,mes.example.co.kr,필요,300,MES API,
mes-dev.example.co.kr,A,10.20.1.10,불필요,300,개발계,",
        "backup-restore" => "서버명,IP,대상,복구시점,복구위치,비고
mes-db01,10.10.2.21,DB mes (테이블 lot_history),2026-12-08 23:00,mes-db-test01 (임시),운영 DB 복구 아님
mes-was01,10.10.1.11,/app/tomcat/conf,2026-12-07 백업본,원위치,설정 원복",
        "server-decommission" => "서버명,IP,OS,용도,구분,데이터처리,반납일자,비고
old-was01,10.10.9.11,CentOS 7,구 MES WAS,폐기,디스크 완전 삭제,2026-12-31,
old-db01,10.10.9.21,CentOS 7,구 MES DB,폐기,백업 후 삭제,2026-12-31,백업 1년 보관
test-vm05,10.20.9.5,Rocky 9,테스트,반납,삭제,2026-12-15,",
        "purchase-request" => "품목,규격,수량,단가,금액,공급사,비고
DB 모니터링 S/W,서버 2대 라이선스(1년),2,3500000,7000000,(주)예시소프트,
SSD,1.92TB NVMe 데이터센터용,4,680000,2720000,(주)예시하드,DB 증설용",
        "weekly-report" => "구분,업무,진행내용,진행률,완료예정일,비고
운영,MES 서버 정기 점검,WAS·DB 8대 점검 완료. 디스크 사용률 높은 2대 정리,100%,2026-12-05,
프로젝트,MES 2차 오픈,운영 서버 4대 구축. 방화벽 정책 신청 완료,60%,2026-12-20,
운영,백업 정책 개선,DB 백업 보관 주기 변경 검토,30%,2026-12-31,",
        "server-check" => "서버명,IP,CPU,메모리,디스크,서비스상태,결과,조치사항
mes-was01,10.10.1.11,35,62,48,정상,정상,
mes-was02,10.10.1.12,38,65,51,정상,정상,
mes-db01,10.10.2.21,55,82,86,정상,주의,아카이브 로그 정리 예정",
        "incident-report" => "일시,담당,조치내용
2026-12-08 14:02,모니터링,MES 응답 지연 알람 발생 (응답 5초 이상)
2026-12-08 14:10,홍길동,DB 세션 급증 확인. 장시간 실행 쿼리 3건 발견
2026-12-08 14:25,김철수,해당 쿼리 세션 종료 및 배치 일시 중지
2026-12-08 14:32,홍길동,응답 시간 정상화 확인 (0.4초)",
        "monthly-report" => "구분,지표,목표,실적,달성률,비고
가용성,MES 서비스 가용률,99.9%,99.95%,100%,
장애,장애 건수,2건 이하,1건,100%,12/08 응답 지연
요청,서비스 요청 처리,200건,214건,107%,
변경,변경 작업 성공률,100%,100%,100%,12건",
        "asset-inventory" => "자산번호,서버명,IP,환경,OS,CPU,메모리,디스크,위치,담당자,비고
SV-2024-001,mes-was01,10.10.1.11,운영,RHEL 9.4,8,32,200,IDC A-03-12,홍길동,
SV-2024-002,mes-was02,10.10.1.12,운영,RHEL 9.4,8,32,200,IDC A-03-13,홍길동,
SV-2024-003,mes-db01,10.10.2.21,운영,Rocky 9.4,16,128,2000,IDC A-04-02,김철수,
SV-2025-014,mes-dev01,10.20.1.11,개발,Rocky 9.4,4,16,100,VM,이영희,",
        "meeting-minutes" => "할일,담당자,기한,상태
운영 서버 방화벽 정책 신청,홍길동,2026-12-11,진행 중
배포 절차서 작성,김철수,2026-12-13,예정
사용자 교육 일정 공지,이영희,2026-12-15,예정",
        _ => return None,
    })
}

// ---------- builder ----------

const LABEL_BG: &str = "#F2F2F2";
const HEAD_BG: &str = "#DDEBF7";

fn all_borders(mut s: Style) -> Style {
    s.bt = Some(Border::thin());
    s.br = Some(Border::thin());
    s.bb = Some(Border::thin());
    s.bl = Some(Border::thin());
    s
}

fn title() -> Style {
    Style { b: true, fs: Some(18.0), ha: Some("center".into()), va: Some("middle".into()), ..Default::default() }
}
fn section() -> Style {
    Style { b: true, fs: Some(11.0), va: Some("middle".into()), ..Default::default() }
}
fn label() -> Style {
    all_borders(Style {
        b: true,
        bg: Some(LABEL_BG.into()),
        ha: Some("center".into()),
        va: Some("middle".into()),
        ..Default::default()
    })
}
fn value() -> Style {
    all_borders(Style { va: Some("middle".into()), ..Default::default() })
}
fn value_center() -> Style {
    all_borders(Style { va: Some("middle".into()), ha: Some("center".into()), ..Default::default() })
}
fn th() -> Style {
    all_borders(Style {
        b: true,
        bg: Some(HEAD_BG.into()),
        ha: Some("center".into()),
        va: Some("middle".into()),
        wrap: true,
        ..Default::default()
    })
}
fn note_box() -> Style {
    all_borders(Style { va: Some("top".into()), wrap: true, ..Default::default() })
}
fn plain_center() -> Style {
    Style { ha: Some("center".into()), va: Some("middle".into()), ..Default::default() }
}
fn small_right() -> Style {
    Style { ha: Some("right".into()), va: Some("middle".into()), fc: Some("#595959".into()), ..Default::default() }
}

struct B {
    s: Sheet,
}

impl B {
    fn new(name: &str, widths: &[f64]) -> Self {
        let mut s = Sheet::new(name);
        s.col_widths = widths.iter().enumerate().map(|(i, &px)| Size { i: i as u32, px }).collect();
        s.print = PrintSetup { landscape: false, fit_width: true, center: true };
        Self { s }
    }

    fn landscape(mut self) -> Self {
        self.s.print.landscape = true;
        self
    }

    fn height(&mut self, r: u32, px: f64) {
        self.s.row_heights.retain(|x| x.i != r);
        self.s.row_heights.push(Size { i: r, px });
    }

    fn set(&mut self, r: u32, c: u32, v: &str, s: Style) {
        self.s.cells.retain(|x| !(x.r == r && x.c == c));
        self.s.cells.push(Cell { r, c, v: v.into(), s: if s.is_empty() { None } else { Some(s) } });
    }

    /// Merged area (or single cell when the range is one cell).
    fn area(&mut self, r1: u32, c1: u32, r2: u32, c2: u32, v: &str, s: Style) {
        self.set(r1, c1, v, s);
        if r2 > r1 || c2 > c1 {
            self.s.merges.push(Range { r1, c1, r2, c2 });
        }
    }

    /// Label + value pairs on one row: `[(label, c1, c2), (value, c1, c2), ...]`.
    fn pairs(&mut self, r: u32, items: &[(&str, u32, u32, bool)]) {
        for &(text, c1, c2, is_label) in items {
            self.area(r, c1, r, c2, text, if is_label { label() } else { value() });
        }
        self.height(r, 26.0);
    }

    /// Korean approval box (결재란) at the top right: header row + sign row.
    fn approval(&mut self, r: u32, cols: &[(u32, u32)], names: &[&str]) {
        let (first, _) = cols[0];
        self.area(r, first - 1, r + 1, first - 1, "결\n재", label());
        for (&(c1, c2), name) in cols.iter().zip(names) {
            self.area(r, c1, r, c2, name, label());
            self.area(r + 1, c1, r + 1, c2, "", value());
        }
        self.height(r, 22.0);
        self.height(r + 1, 46.0);
    }

    fn table_head(&mut self, r: u32, heads: &[&str]) {
        for (c, h) in heads.iter().enumerate() {
            self.set(r, c as u32, h, th());
        }
        // Two-line headers ("CPU\n(Core)") need room for both lines.
        let two_lines = heads.iter().any(|h| h.contains('\n'));
        self.height(r, if two_lines { 42.0 } else { 30.0 });
    }

    fn table_row(&mut self, r: u32, cols: &[(&str, bool)]) {
        for (c, (v, center)) in cols.iter().enumerate() {
            self.set(r, c as u32, v, if *center { value_center() } else { value() });
        }
        self.height(r, 24.0);
    }

    /// Header cells spanning columns: `[(text, c1, c2)]`.
    fn heads(&mut self, r: u32, items: &[(&str, u32, u32)]) {
        for &(t, c1, c2) in items {
            self.area(r, c1, r, c2, t, th());
        }
        let two = items.iter().any(|i| i.0.contains('\n'));
        self.height(r, if two { 42.0 } else { 30.0 });
    }

    /// Table row cells spanning columns: `[(text, c1, c2, center)]`.
    fn cells(&mut self, r: u32, items: &[(&str, u32, u32, bool)]) {
        for &(t, c1, c2, center) in items {
            self.area(r, c1, r, c2, t, if center { value_center() } else { value() });
        }
        self.height(r, 24.0);
    }

    /// Section title at `r` and a framed text box below it.
    fn note(&mut self, r: u32, title: &str, text: &str, last_col: u32, h: f64) {
        self.set(r, 0, title, section());
        self.height(r, 26.0);
        self.area(r + 1, 0, r + 1, last_col, text, note_box());
        self.height(r + 1, h);
    }

    fn section_at(&mut self, r: u32, title: &str) {
        self.set(r, 0, title, section());
        self.height(r, 26.0);
    }

    /// Set a number format (and right alignment) on a cell.
    fn number(&mut self, r: u32, c: u32, nf: &str) {
        if let Some(cell) = self.s.cells.iter_mut().find(|x| x.r == r && x.c == c) {
            let s = cell.s.get_or_insert_with(Style::default);
            s.nf = Some(nf.into());
            s.ha = Some("right".into());
        }
    }

    fn wrap(&mut self, r: u32, c: u32) {
        if let Some(cell) = self.s.cells.iter_mut().find(|x| x.r == r && x.c == c) {
            cell.s.get_or_insert_with(Style::default).wrap = true;
        }
    }

    fn done(mut self) -> Sheet {
        self.s.sort_cells();
        self.s
    }
}

// ---------- templates ----------

fn server_resource() -> Sheet {
    // A    B      C     D      E     F      G      H      I
    // No | 서버명 | 환경 | OS | CPU | 메모리 | 디스크 | IP | 비고
    let mut b = B::new("서버 자원 신청서", &[44.0, 150.0, 70.0, 120.0, 70.0, 80.0, 80.0, 110.0, 140.0]).landscape();
    b.area(0, 0, 1, 5, "서버 자원 신청서", title());
    b.approval(0, &[(7, 7), (8, 8)], &["담당", "팀장"]);
    // approval box needs 3 cols: 결재 label at G (6), names at H, I
    b.set(2, 8, "문서번호: {{문서번호}}", small_right());

    b.set(3, 0, "1. 신청자 정보", section());
    b.height(3, 26.0);
    b.pairs(4, &[("신청자", 0, 1, true), ("{{신청자}}", 2, 3, false), ("소속 부서", 4, 5, true), ("{{부서}}", 6, 8, false)]);
    b.pairs(5, &[("연락처", 0, 1, true), ("{{연락처}}", 2, 3, false), ("신청일", 4, 5, true), ("{{신청일|오늘}}", 6, 8, false)]);

    b.set(7, 0, "2. 신청 내용", section());
    b.height(7, 26.0);
    b.pairs(8, &[("업무 시스템", 0, 1, true), ("{{시스템명}}", 2, 3, false), ("신청 구분", 4, 5, true), ("{{구분|신규}}", 6, 8, false)]);
    b.pairs(9, &[("사용 목적", 0, 1, true), ("{{사용목적}}", 2, 3, false), ("사용 기간", 4, 5, true), ("{{사용기간|상시}}", 6, 8, false)]);
    b.pairs(10, &[("희망 완료일", 0, 1, true), ("{{희망완료일}}", 2, 3, false), ("비용 부서", 4, 5, true), ("{{비용부서}}", 6, 8, false)]);

    b.set(12, 0, "3. 자원 명세", section());
    b.height(12, 26.0);
    b.table_head(13, &["No", "서버명(호스트명)", "환경", "OS", "CPU\n(Core)", "메모리\n(GB)", "디스크\n(GB)", "IP", "비고"]);
    b.table_row(
        14,
        &[
            ("{{@#}}", true),
            ("{{@서버명}}", false),
            ("{{@환경}}", true),
            ("{{@OS}}", false),
            ("{{@CPU}}", true),
            ("{{@메모리}}", true),
            ("{{@디스크}}", true),
            ("{{@IP}}", true),
            ("{{@비고}}", false),
        ],
    );

    b.set(16, 0, "4. 요청 사항", section());
    b.height(16, 26.0);
    b.area(17, 0, 17, 8, "{{요청사항}}", note_box());
    b.height(17, 90.0);

    b.area(19, 0, 19, 8, "위와 같이 서버 자원을 신청합니다.", plain_center());
    b.height(19, 30.0);
    b.area(20, 0, 20, 8, "{{신청일|오늘}}      신청자: {{신청자}}  (서명)", Style { ha: Some("right".into()), ..plain_center() });
    b.done()
}

fn access_request() -> Sheet {
    // No | 대상 시스템 | 서버/호스트 | 계정 | 권한 | 접근 유형 | 사용 기간 | 사유
    let mut b = B::new("계정·권한 신청서", &[44.0, 130.0, 140.0, 100.0, 130.0, 90.0, 120.0, 170.0]).landscape();
    b.area(0, 0, 1, 4, "계정·권한 신청서", title());
    b.approval(0, &[(6, 6), (7, 7)], &["담당", "보안 담당"]);

    b.set(3, 0, "1. 신청자 정보", section());
    b.height(3, 26.0);
    b.pairs(4, &[("신청자", 0, 1, true), ("{{신청자}}", 2, 3, false), ("소속 부서", 4, 4, true), ("{{부서}}", 5, 7, false)]);
    b.pairs(5, &[("사번", 0, 1, true), ("{{사번}}", 2, 3, false), ("연락처", 4, 4, true), ("{{연락처}}", 5, 7, false)]);
    b.pairs(6, &[("신청 구분", 0, 1, true), ("{{구분|신규}}", 2, 3, false), ("신청일", 4, 4, true), ("{{신청일|오늘}}", 5, 7, false)]);

    b.set(8, 0, "2. 신청 대상", section());
    b.height(8, 26.0);
    b.table_head(9, &["No", "대상 시스템", "서버 / 호스트", "계정", "권한\n(예: sudo, read)", "접근 유형", "사용 기간", "사유"]);
    b.table_row(
        10,
        &[
            ("{{@#}}", true),
            ("{{@시스템}}", false),
            ("{{@서버}}", false),
            ("{{@계정}}", true),
            ("{{@권한}}", false),
            ("{{@접근유형}}", true),
            ("{{@사용기간}}", true),
            ("{{@사유}}", false),
        ],
    );

    b.set(12, 0, "3. 신청 사유", section());
    b.height(12, 26.0);
    b.area(13, 0, 13, 7, "{{신청사유}}", note_box());
    b.height(13, 70.0);

    b.set(15, 0, "4. 보안 서약", section());
    b.height(15, 26.0);
    b.area(
        16,
        0,
        16,
        7,
        "본인은 부여받은 계정과 권한을 업무 목적으로만 사용하고, 계정을 타인과 공유하지 않으며, 사용 기간이 끝나거나 업무가 바뀌면 즉시 반납하겠습니다.\n위 사항을 위반할 경우 회사의 보안 규정에 따른 조치를 받겠습니다.",
        note_box(),
    );
    b.height(16, 56.0);
    b.area(18, 0, 18, 7, "{{신청일|오늘}}      신청자: {{신청자}}  (서명)", Style { ha: Some("right".into()), ..plain_center() });
    b.done()
}

fn firewall_request() -> Sheet {
    // No | 출발지 IP | 출발지 설명 | 목적지 IP | 목적지 설명 | 포트 | 프로토콜 | 사용 기간 | 비고
    let mut b = B::new("방화벽 정책 신청서", &[44.0, 120.0, 130.0, 120.0, 130.0, 80.0, 70.0, 110.0, 130.0]).landscape();
    b.area(0, 0, 1, 5, "방화벽 정책 신청서", title());
    b.approval(0, &[(7, 7), (8, 8)], &["담당", "보안 담당"]);

    b.set(3, 0, "1. 신청 정보", section());
    b.height(3, 26.0);
    b.pairs(4, &[("신청자", 0, 1, true), ("{{신청자}}", 2, 3, false), ("소속 부서", 4, 5, true), ("{{부서}}", 6, 8, false)]);
    b.pairs(5, &[("업무 시스템", 0, 1, true), ("{{시스템명}}", 2, 3, false), ("신청일", 4, 5, true), ("{{신청일|오늘}}", 6, 8, false)]);
    b.pairs(6, &[("신청 구분", 0, 1, true), ("{{구분|신규}}", 2, 3, false), ("적용 희망일", 4, 5, true), ("{{적용일}}", 6, 8, false)]);

    b.set(8, 0, "2. 정책 목록", section());
    b.height(8, 26.0);
    b.table_head(9, &["No", "출발지 IP", "출발지 설명", "목적지 IP", "목적지 설명", "포트", "프로토콜", "사용 기간", "비고"]);
    b.table_row(
        10,
        &[
            ("{{@#}}", true),
            ("{{@출발지IP}}", true),
            ("{{@출발지설명}}", false),
            ("{{@목적지IP}}", true),
            ("{{@목적지설명}}", false),
            ("{{@포트}}", true),
            ("{{@프로토콜}}", true),
            ("{{@사용기간}}", true),
            ("{{@비고}}", false),
        ],
    );

    b.set(12, 0, "3. 신청 사유", section());
    b.height(12, 26.0);
    b.area(13, 0, 13, 8, "{{신청사유}}", note_box());
    b.height(13, 80.0);
    b.done()
}

fn weekly_report() -> Sheet {
    // 구분 | 업무 | 진행 내용 | 진행률 | 완료 예정일 | 비고
    let mut b = B::new("주간 업무 보고", &[90.0, 180.0, 330.0, 70.0, 100.0, 140.0]);
    b.area(0, 0, 0, 5, "주간 업무 보고", title());
    b.height(0, 44.0);
    b.area(1, 0, 1, 5, "{{기간}}", Style { ha: Some("center".into()), fc: Some("#595959".into()), ..Default::default() });

    b.pairs(3, &[("부서", 0, 0, true), ("{{부서}}", 1, 1, false), ("작성자", 2, 2, true), ("{{작성자}}", 3, 5, false)]);
    // value cell of 작성자 spans D:F; keep 작성일 on the next row.
    b.pairs(4, &[("작성일", 0, 0, true), ("{{작성일|오늘}}", 1, 1, false), ("보고 대상", 2, 2, true), ("{{보고대상}}", 3, 5, false)]);

    b.set(6, 0, "1. 업무 진행 현황", section());
    b.height(6, 26.0);
    b.table_head(7, &["구분", "업무", "진행 내용", "진행률", "완료 예정일", "비고"]);
    b.table_row(
        8,
        &[
            ("{{@구분}}", true),
            ("{{@업무}}", false),
            ("{{@진행내용}}", false),
            ("{{@진행률}}", true),
            ("{{@완료예정일}}", true),
            ("{{@비고}}", false),
        ],
    );
    // Long progress text wraps.
    if let Some(c) = b.s.cells.iter_mut().find(|c| c.r == 8 && c.c == 2)
        && let Some(s) = c.s.as_mut() {
            s.wrap = true;
        }

    b.set(10, 0, "2. 이슈 및 협조 요청", section());
    b.height(10, 26.0);
    b.area(11, 0, 11, 5, "{{이슈}}", note_box());
    b.height(11, 80.0);

    b.set(13, 0, "3. 다음 주 계획", section());
    b.height(13, 26.0);
    b.area(14, 0, 14, 5, "{{다음주계획}}", note_box());
    b.height(14, 80.0);
    b.done()
}

fn server_check() -> Sheet {
    // No | 서버명 | IP | CPU | 메모리 | 디스크 | 서비스 상태 | 결과 | 조치 사항
    let mut b = B::new("서버 점검 결과 보고서", &[44.0, 140.0, 110.0, 70.0, 70.0, 70.0, 110.0, 70.0, 200.0]).landscape();
    b.area(0, 0, 1, 5, "서버 점검 결과 보고서", title());
    b.approval(0, &[(7, 7), (8, 8)], &["점검자", "확인자"]);

    b.set(3, 0, "1. 점검 개요", section());
    b.height(3, 26.0);
    b.pairs(4, &[("점검일", 0, 1, true), ("{{점검일|오늘}}", 2, 3, false), ("점검자", 4, 5, true), ("{{점검자}}", 6, 8, false)]);
    b.pairs(5, &[("점검 대상", 0, 1, true), ("{{점검대상}}", 2, 3, false), ("점검 구분", 4, 5, true), ("{{점검구분|정기 점검}}", 6, 8, false)]);

    b.set(7, 0, "2. 점검 결과", section());
    b.height(7, 26.0);
    b.table_head(8, &["No", "서버명", "IP", "CPU\n(%)", "메모리\n(%)", "디스크\n(%)", "서비스 상태", "결과", "조치 사항"]);
    b.table_row(
        9,
        &[
            ("{{@#}}", true),
            ("{{@서버명}}", false),
            ("{{@IP}}", true),
            ("{{@CPU}}", true),
            ("{{@메모리}}", true),
            ("{{@디스크}}", true),
            ("{{@서비스상태}}", true),
            ("{{@결과}}", true),
            ("{{@조치사항}}", false),
        ],
    );

    b.set(11, 0, "3. 종합 의견", section());
    b.height(11, 26.0);
    b.area(12, 0, 12, 8, "{{종합의견}}", note_box());
    b.height(12, 80.0);
    b.area(14, 0, 14, 8, "결과 기준: 정상(80% 미만) · 주의(80~90%) · 이상(90% 이상 또는 서비스 중단)", small_right());
    b.done()
}


// ---------- more templates ----------

fn sign_line(b: &mut B, r: u32, last: u32, who: &str) {
    b.area(r, 0, r, last, &format!("{{{{신청일|오늘}}}}      {who}: {{{{신청자}}}}  (서명)"), Style { ha: Some("right".into()), ..plain_center() });
}

fn change_request() -> Sheet {
    // A No | B 시각 | C..F 작업 내용 | G 담당 | H..I 확인
    let mut b = B::new("변경 작업 계획서", &[44.0, 90.0, 120.0, 110.0, 90.0, 110.0, 100.0, 100.0, 100.0]).landscape();
    b.area(0, 0, 1, 4, "변경 작업 계획서", title());
    b.approval(0, &[(6, 6), (7, 7), (8, 8)], &["작업자", "팀장", "운영 책임"]);
    b.section_at(3, "1. 작업 개요");
    b.pairs(4, &[("작업명", 0, 1, true), ("{{작업명}}", 2, 8, false)]);
    b.pairs(5, &[("작업 일시", 0, 1, true), ("{{작업일시}}", 2, 4, false), ("예상 소요", 5, 6, true), ("{{소요시간|1시간}}", 7, 8, false)]);
    b.pairs(6, &[("작업자", 0, 1, true), ("{{작업자}}", 2, 4, false), ("대상 시스템", 5, 6, true), ("{{시스템명}}", 7, 8, false)]);
    b.pairs(7, &[("변경 구분", 0, 1, true), ("{{구분|정기}}", 2, 4, false), ("서비스 영향", 5, 6, true), ("{{서비스영향|없음}}", 7, 8, false)]);
    b.section_at(9, "2. 작업 절차");
    b.heads(10, &[("No", 0, 0), ("시각", 1, 1), ("작업 내용", 2, 5), ("담당", 6, 6), ("확인", 7, 8)]);
    b.cells(11, &[("{{@#}}", 0, 0, true), ("{{@시각}}", 1, 1, true), ("{{@작업내용}}", 2, 5, false), ("{{@담당}}", 6, 6, true), ("{{@확인}}", 7, 8, true)]);
    b.wrap(11, 2);
    b.note(13, "3. 영향 범위 및 사전 공지", "{{영향범위}}", 8, 60.0);
    b.note(15, "4. 원복(롤백) 계획", "{{원복계획}}", 8, 70.0);
    b.note(17, "5. 사후 점검", "{{사후점검}}", 8, 60.0);
    b.done()
}

fn deploy_request() -> Sheet {
    // No | 대상 서버 | 모듈 | 버전 | 경로(4..5) | 비고(6..7)
    let mut b = B::new("배포 요청서", &[44.0, 130.0, 130.0, 80.0, 110.0, 110.0, 110.0, 130.0]).landscape();
    b.area(0, 0, 1, 4, "배포 요청서", title());
    b.approval(0, &[(6, 6), (7, 7)], &["개발", "운영"]);
    b.section_at(3, "1. 요청 정보");
    b.pairs(4, &[("요청자", 0, 1, true), ("{{요청자}}", 2, 3, false), ("소속 부서", 4, 5, true), ("{{부서}}", 6, 7, false)]);
    b.pairs(5, &[("업무 시스템", 0, 1, true), ("{{시스템명}}", 2, 3, false), ("배포 일시", 4, 5, true), ("{{배포일시}}", 6, 7, false)]);
    b.pairs(6, &[("배포 구분", 0, 1, true), ("{{구분|정기 배포}}", 2, 3, false), ("긴급 여부", 4, 5, true), ("{{긴급|아니오}}", 6, 7, false)]);
    b.section_at(8, "2. 배포 대상");
    b.heads(9, &[("No", 0, 0), ("대상 서버", 1, 1), ("모듈 / 패키지", 2, 2), ("버전", 3, 3), ("배포 경로", 4, 5), ("비고", 6, 7)]);
    b.cells(10, &[("{{@#}}", 0, 0, true), ("{{@서버}}", 1, 1, false), ("{{@모듈}}", 2, 2, false), ("{{@버전}}", 3, 3, true), ("{{@경로}}", 4, 5, false), ("{{@비고}}", 6, 7, false)]);
    b.note(12, "3. 변경 내용", "{{변경내용}}", 7, 80.0);
    b.note(14, "4. 배포 후 확인 사항", "{{확인사항}}", 7, 60.0);
    b.done()
}

fn dns_cert_request() -> Sheet {
    // No | 도메인 | 유형 | 값 | 인증서 | TTL | 용도 | 비고
    let mut b = B::new("도메인·인증서 신청서", &[44.0, 180.0, 70.0, 150.0, 80.0, 60.0, 130.0, 120.0]);
    b.area(0, 0, 1, 4, "도메인·인증서 신청서", title());
    b.approval(0, &[(6, 6), (7, 7)], &["담당", "팀장"]);
    b.section_at(3, "1. 신청 정보");
    b.pairs(4, &[("신청자", 0, 1, true), ("{{신청자}}", 2, 3, false), ("소속 부서", 4, 5, true), ("{{부서}}", 6, 7, false)]);
    b.pairs(5, &[("연락처", 0, 1, true), ("{{연락처}}", 2, 3, false), ("신청일", 4, 5, true), ("{{신청일|오늘}}", 6, 7, false)]);
    b.pairs(6, &[("업무 시스템", 0, 1, true), ("{{시스템명}}", 2, 3, false), ("적용 희망일", 4, 5, true), ("{{적용일}}", 6, 7, false)]);
    b.section_at(8, "2. 도메인 목록");
    b.table_head(9, &["No", "도메인", "유형", "값 (IP / 대상)", "인증서", "TTL", "용도", "비고"]);
    b.table_row(
        10,
        &[("{{@#}}", true), ("{{@도메인}}", false), ("{{@유형}}", true), ("{{@값}}", false), ("{{@인증서}}", true), ("{{@TTL}}", true), ("{{@용도}}", false), ("{{@비고}}", false)],
    );
    b.note(12, "3. 신청 사유", "{{신청사유}}", 7, 70.0);
    b.set(14, 0, "※ 인증서: 필요 / 불필요. 유형: A, CNAME, TXT 등", small_left());
    b.done()
}

fn backup_restore() -> Sheet {
    // No | 서버명 | IP | 대상(3..4) | 복구 시점 | 복구 위치 | 비고
    let mut b = B::new("백업·복구 요청서", &[44.0, 120.0, 110.0, 120.0, 110.0, 130.0, 140.0, 130.0]).landscape();
    b.area(0, 0, 1, 4, "백업·복구 요청서", title());
    b.approval(0, &[(6, 6), (7, 7)], &["담당", "팀장"]);
    b.section_at(3, "1. 요청 정보");
    b.pairs(4, &[("요청자", 0, 1, true), ("{{요청자}}", 2, 3, false), ("소속 부서", 4, 5, true), ("{{부서}}", 6, 7, false)]);
    b.pairs(5, &[("요청 구분", 0, 1, true), ("{{구분|복구}}", 2, 3, false), ("요청일", 4, 5, true), ("{{요청일|오늘}}", 6, 7, false)]);
    b.pairs(6, &[("희망 완료", 0, 1, true), ("{{희망완료일시}}", 2, 3, false), ("긴급 여부", 4, 5, true), ("{{긴급|아니오}}", 6, 7, false)]);
    b.section_at(8, "2. 대상");
    b.heads(9, &[("No", 0, 0), ("서버명", 1, 1), ("IP", 2, 2), ("대상 경로 / DB", 3, 4), ("복구 시점", 5, 5), ("복구 위치", 6, 6), ("비고", 7, 7)]);
    b.cells(10, &[("{{@#}}", 0, 0, true), ("{{@서버명}}", 1, 1, false), ("{{@IP}}", 2, 2, true), ("{{@대상}}", 3, 4, false), ("{{@복구시점}}", 5, 5, true), ("{{@복구위치}}", 6, 6, false), ("{{@비고}}", 7, 7, false)]);
    b.note(12, "3. 요청 사유", "{{요청사유}}", 7, 70.0);
    b.done()
}

fn server_decommission() -> Sheet {
    // No | 서버명 | IP | OS | 용도 | 구분 | 데이터 처리 | 반납일자 | 비고
    let mut b = B::new("서버 반납·폐기 신청서", &[44.0, 120.0, 110.0, 100.0, 120.0, 90.0, 130.0, 100.0, 110.0]).landscape();
    b.area(0, 0, 1, 5, "서버 반납·폐기 신청서", title());
    b.approval(0, &[(7, 7), (8, 8)], &["담당", "팀장"]);
    b.section_at(3, "1. 신청자 정보");
    b.pairs(4, &[("신청자", 0, 1, true), ("{{신청자}}", 2, 3, false), ("소속 부서", 4, 5, true), ("{{부서}}", 6, 8, false)]);
    b.pairs(5, &[("연락처", 0, 1, true), ("{{연락처}}", 2, 3, false), ("신청일", 4, 5, true), ("{{신청일|오늘}}", 6, 8, false)]);
    b.section_at(7, "2. 대상 서버");
    b.table_head(8, &["No", "서버명", "IP", "OS", "용도", "구분\n(반납/폐기)", "데이터 처리", "반납 일자", "비고"]);
    b.table_row(
        9,
        &[("{{@#}}", true), ("{{@서버명}}", false), ("{{@IP}}", true), ("{{@OS}}", false), ("{{@용도}}", false), ("{{@구분}}", true), ("{{@데이터처리}}", false), ("{{@반납일자}}", true), ("{{@비고}}", false)],
    );
    b.note(11, "3. 반납·폐기 사유", "{{사유}}", 8, 60.0);
    b.note(
        13,
        "4. 확인 사항",
        "□ 서비스·배치·연계 중지를 확인했습니다.\n□ 필요한 데이터는 백업했고, 남은 데이터는 복구할 수 없게 삭제하는 데 동의합니다.\n□ 모니터링·백업·방화벽·DNS 등록 해제를 요청합니다.",
        8,
        64.0,
    );
    sign_line(&mut b, 15, 8, "신청자");
    b.done()
}

fn purchase_request() -> Sheet {
    // No | 품목 | 규격 | 수량 | 단가 | 금액 | 공급사 | 비고
    let mut b = B::new("SW·HW 구매 요청서", &[44.0, 170.0, 170.0, 60.0, 110.0, 120.0, 130.0, 120.0]).landscape();
    b.area(0, 0, 1, 3, "SW·HW 구매 요청서", title());
    b.approval(0, &[(5, 5), (6, 6), (7, 7)], &["담당", "팀장", "부서장"]);
    b.section_at(3, "1. 요청 정보");
    b.pairs(4, &[("요청자", 0, 1, true), ("{{요청자}}", 2, 3, false), ("소속 부서", 4, 4, true), ("{{부서}}", 5, 7, false)]);
    b.pairs(5, &[("요청일", 0, 1, true), ("{{요청일|오늘}}", 2, 3, false), ("희망 납기", 4, 4, true), ("{{희망납기}}", 5, 7, false)]);
    b.pairs(6, &[("예산 항목", 0, 1, true), ("{{예산항목}}", 2, 3, false), ("총 금액(원)", 4, 4, true), ("{{총금액}}", 5, 7, false)]);
    b.number(6, 5, "#,##0");
    b.section_at(8, "2. 구매 품목");
    b.table_head(9, &["No", "품목", "규격 / 사양", "수량", "단가(원)", "금액(원)", "공급사", "비고"]);
    b.table_row(
        10,
        &[("{{@#}}", true), ("{{@품목}}", false), ("{{@규격}}", false), ("{{@수량}}", true), ("{{@단가}}", false), ("{{@금액}}", false), ("{{@공급사}}", false), ("{{@비고}}", false)],
    );
    b.number(10, 4, "#,##0");
    b.number(10, 5, "#,##0");
    b.note(12, "3. 구매 사유 및 기대 효과", "{{구매사유}}", 7, 80.0);
    b.set(14, 0, "※ 견적서를 첨부해 주세요. 금액은 부가세 포함 기준입니다.", small_left());
    b.done()
}

fn incident_report() -> Sheet {
    // No | 일시(1..2) | 담당 | 조치 내용(4..8)
    let mut b = B::new("장애 보고서", &[44.0, 90.0, 90.0, 90.0, 100.0, 100.0, 100.0, 100.0, 120.0]).landscape();
    b.area(0, 0, 1, 4, "장애 보고서", title());
    b.approval(0, &[(6, 6), (7, 7), (8, 8)], &["보고자", "팀장", "운영 책임"]);
    b.section_at(3, "1. 장애 개요");
    b.pairs(4, &[("장애명", 0, 1, true), ("{{장애명}}", 2, 8, false)]);
    b.pairs(5, &[("발생 일시", 0, 1, true), ("{{발생일시|지금}}", 2, 4, false), ("복구 일시", 5, 6, true), ("{{복구일시}}", 7, 8, false)]);
    b.pairs(6, &[("장애 등급", 0, 1, true), ("{{등급|3등급}}", 2, 4, false), ("영향 시간", 5, 6, true), ("{{영향시간}}", 7, 8, false)]);
    b.pairs(7, &[("대상 시스템", 0, 1, true), ("{{시스템명}}", 2, 4, false), ("보고자", 5, 6, true), ("{{보고자}}", 7, 8, false)]);
    b.note(9, "2. 영향 범위", "{{영향범위}}", 8, 56.0);
    b.section_at(11, "3. 조치 경과");
    b.heads(12, &[("No", 0, 0), ("일시", 1, 2), ("담당", 3, 3), ("조치 내용", 4, 8)]);
    b.cells(13, &[("{{@#}}", 0, 0, true), ("{{@일시}}", 1, 2, true), ("{{@담당}}", 3, 3, true), ("{{@조치내용}}", 4, 8, false)]);
    b.wrap(13, 4);
    b.note(15, "4. 원인", "{{원인}}", 8, 70.0);
    b.note(17, "5. 재발 방지 대책", "{{재발방지}}", 8, 70.0);
    b.done()
}

fn monthly_report() -> Sheet {
    // 구분 | 지표 | 목표 | 실적 | 달성률 | 비고
    let mut b = B::new("월간 운영 보고서", &[100.0, 190.0, 100.0, 100.0, 90.0, 190.0]);
    b.area(0, 0, 0, 5, "월간 운영 보고서", title());
    b.height(0, 44.0);
    b.area(1, 0, 1, 5, "{{보고월}}", Style { ha: Some("center".into()), fc: Some("#595959".into()), ..Default::default() });
    b.pairs(3, &[("부서", 0, 0, true), ("{{부서}}", 1, 1, false), ("작성자", 2, 2, true), ("{{작성자}}", 3, 5, false)]);
    b.pairs(4, &[("작성일", 0, 0, true), ("{{작성일|오늘}}", 1, 1, false), ("보고 대상", 2, 2, true), ("{{보고대상}}", 3, 5, false)]);
    b.section_at(6, "1. 운영 지표");
    b.table_head(7, &["구분", "지표", "목표", "실적", "달성률", "비고"]);
    b.table_row(8, &[("{{@구분}}", true), ("{{@지표}}", false), ("{{@목표}}", true), ("{{@실적}}", true), ("{{@달성률}}", true), ("{{@비고}}", false)]);
    b.note(10, "2. 주요 장애 및 이슈", "{{장애이슈}}", 5, 80.0);
    b.note(12, "3. 주요 작업 실적", "{{주요작업}}", 5, 80.0);
    b.note(14, "4. 다음 달 계획", "{{다음달계획}}", 5, 80.0);
    b.done()
}

fn asset_inventory() -> Sheet {
    let heads = ["No", "자산번호", "서버명", "IP", "환경", "OS", "CPU", "메모리\n(GB)", "디스크\n(GB)", "위치 (랙)", "담당자", "비고"];
    let mut b = B::new("서버 자산 현황표", &[44.0, 100.0, 120.0, 110.0, 60.0, 100.0, 50.0, 70.0, 70.0, 110.0, 80.0, 130.0]).landscape();
    b.area(0, 0, 0, 11, "서버 자산 현황표", title());
    b.height(0, 44.0);
    b.area(1, 0, 1, 11, "기준일: {{기준일|오늘}}    작성: {{부서}} {{작성자}}", small_right());
    b.table_head(3, &heads);
    b.table_row(
        4,
        &[
            ("{{@#}}", true),
            ("{{@자산번호}}", true),
            ("{{@서버명}}", false),
            ("{{@IP}}", true),
            ("{{@환경}}", true),
            ("{{@OS}}", false),
            ("{{@CPU}}", true),
            ("{{@메모리}}", true),
            ("{{@디스크}}", true),
            ("{{@위치}}", false),
            ("{{@담당자}}", true),
            ("{{@비고}}", false),
        ],
    );
    let mut s = b.done();
    s.freeze_rows = 4; // title + header stay visible
    s
}

fn meeting_minutes() -> Sheet {
    // 6 columns
    let mut b = B::new("회의록", &[90.0, 170.0, 170.0, 90.0, 110.0, 150.0]);
    b.area(0, 0, 0, 5, "회의록", title());
    b.height(0, 44.0);
    b.pairs(2, &[("회의명", 0, 0, true), ("{{회의명}}", 1, 5, false)]);
    b.pairs(3, &[("일시", 0, 0, true), ("{{일시|지금}}", 1, 2, false), ("장소", 3, 3, true), ("{{장소}}", 4, 5, false)]);
    b.pairs(4, &[("주관", 0, 0, true), ("{{주관}}", 1, 2, false), ("작성자", 3, 3, true), ("{{작성자}}", 4, 5, false)]);
    b.area(5, 0, 5, 0, "참석자", label());
    b.area(5, 1, 5, 5, "{{참석자}}", all_borders(Style { va: Some("middle".into()), wrap: true, ..Default::default() }));
    b.height(5, 40.0);
    b.note(7, "1. 안건", "{{안건}}", 5, 60.0);
    b.note(9, "2. 논의 내용", "{{논의내용}}", 5, 130.0);
    b.note(11, "3. 결정 사항", "{{결정사항}}", 5, 60.0);
    b.section_at(13, "4. 실행 항목");
    b.heads(14, &[("No", 0, 0), ("실행 항목", 1, 2), ("담당자", 3, 3), ("기한", 4, 4), ("상태", 5, 5)]);
    b.cells(15, &[("{{@#}}", 0, 0, true), ("{{@할일}}", 1, 2, false), ("{{@담당자}}", 3, 3, true), ("{{@기한}}", 4, 4, true), ("{{@상태}}", 5, 5, true)]);
    b.done()
}

fn small_left() -> Style {
    Style { va: Some("middle".into()), fc: Some("#595959".into()), ..Default::default() }
}


// ---------- form spec (설계서) ----------

/// A sheet documenting a template: fields with cell, label, default; table columns with cell,
/// header and an example value. Used by the app ([양식 설계서] → 시트로 만들기) and the CLI.
pub fn spec_sheet(name: &str, template: &Sheet, sample: Option<&[Vec<String>]>) -> Sheet {
    let info = crate::template::scan(template);
    let mut b = B::new(&format!("{name} 설계서"), &[44.0, 150.0, 150.0, 110.0, 120.0, 260.0]);
    b.area(0, 0, 0, 5, &format!("양식 설계서 — {name}"), title());
    b.height(0, 44.0);
    let repeat = info.repeat_rows.iter().map(|r| (r + 1).to_string()).collect::<Vec<_>>().join(", ");
    b.area(1, 0, 1, 5, &format!("입력 항목 {}개 · 표 열 {}개 · 반복 행 {}", info.fields.len(), info.columns.len(), if repeat.is_empty() { "없음".into() } else { format!("{repeat}행") }), small_right());

    let mut r = 3;
    b.section_at(r, "1. 입력 항목 ({{이름}}: 양식을 만들 때 입력받는 값)");
    r += 1;
    b.table_head(r, &["No", "항목 키", "양식 표기 (라벨)", "셀 위치", "기본값", "입력 형태 / 비고"]);
    r += 1;
    if info.fields.is_empty() {
        b.area(r, 0, r, 5, "(없음)", value_center());
        r += 1;
    }
    for (i, f) in info.fields.iter().enumerate() {
        let def = match f.default.as_str() {
            "오늘" | "today" => "오늘 (생성한 날짜)".to_string(),
            "지금" | "now" => "지금 (날짜·시각)".to_string(),
            d => d.to_string(),
        };
        let kind = if f.multiline { "여러 줄" } else { "한 줄" };
        let note = if f.cells.len() > 1 { format!("{kind} · {}곳에 같은 값", f.cells.len()) } else { kind.to_string() };
        b.table_row(
            r,
            &[
                (&(i + 1).to_string(), true),
                (&format!("{{{{{}}}}}", f.name), false),
                (&f.label, false),
                (&f.cells.join(", "), true),
                (&def, false),
                (&note, false),
            ],
        );
        r += 1;
    }

    r += 1;
    b.section_at(r, "2. 표 열 ({{@열}}: 데이터의 같은 이름 열 값이 행마다 들어감)");
    r += 1;
    b.table_head(r, &["No", "항목 키", "양식 머리글", "셀 위치", "데이터 열 이름", "예시 값"]);
    r += 1;
    if info.column_specs.is_empty() {
        b.area(r, 0, r, 5, "(없음)", value_center());
        r += 1;
    }
    let key = |x: &str| x.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase();
    for (i, c) in info.column_specs.iter().enumerate() {
        let auto = matches!(c.name.as_str(), "#" | "번호" | "순번" | "No" | "no" | "NO");
        let (data_col, example) = if auto {
            ("(자동 번호)".to_string(), "1, 2, 3 …".to_string())
        } else {
            let ex = sample.and_then(|rows| {
                let idx = rows.first()?.iter().position(|h| key(h) == key(&c.name))?;
                rows.get(1)?.get(idx).cloned()
            });
            (c.name.clone(), ex.unwrap_or_default())
        };
        b.table_row(
            r,
            &[
                (&(i + 1).to_string(), true),
                (&format!("{{{{@{}}}}}", c.name), false),
                (&c.label, false),
                (&c.cell, true),
                (&data_col, false),
                (&example, false),
            ],
        );
        r += 1;
    }

    r += 1;
    b.note(
        r,
        "3. 규칙",
        "· 데이터(엑셀 복사·CSV·JSON)의 첫 행 열 이름이 '데이터 열 이름'과 같으면 연결됩니다 (띄어쓰기·대소문자 무시).\n· 반복 행은 데이터 행 수만큼 늘어나고, 아래 내용은 그만큼 밀려납니다.\n· '데이터 행마다 시트 만들기'에서는 데이터 열 이름이 입력 항목 키와 같으면 그 값으로 채웁니다.\n· {{오늘}} {{지금}}은 입력 없이 자동으로 채워집니다.",
        5,
        84.0,
    );
    let mut s = b.done();
    s.print.landscape = false;
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::template;

    #[test]
    fn all_templates_scan_and_fill() {
        for info in LIST {
            let s = get(info.id).unwrap();
            let t = template::scan(&s);
            assert!(!t.fields.is_empty(), "{}", info.id);
            assert_eq!(t.repeat_rows.len(), 1, "{}", info.id);
            // No overlapping merges.
            for (i, a) in s.merges.iter().enumerate() {
                for b in &s.merges[i + 1..] {
                    let overlap = a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;
                    assert!(!overlap, "{}: {:?} {:?}", info.id, a, b);
                }
            }
            let bytes = crate::xlsx_write::to_bytes(&crate::model::Workbook { sheets: vec![s.clone()] }).unwrap();
            let back = crate::xlsx_read::read(std::io::Cursor::new(bytes)).unwrap();
            assert_eq!(back.sheets[0].merges.len(), s.merges.len(), "{}", info.id);
        }
    }

    #[test]
    fn samples_match_columns() {
        for info in LIST {
            let s = get(info.id).unwrap();
            let t = template::scan(&s);
            let rows = crate::csvio::parse_table_text(sample(info.id).expect(info.id)).unwrap();
            let key = |x: &str| x.replace(' ', "").to_lowercase();
            let cols: Vec<_> = t.columns.iter().filter(|c| c.as_str() != "#").map(|c| key(c)).collect();
            let header: Vec<_> = rows[0].iter().map(|h| key(h)).collect();
            for c in &cols {
                assert!(header.contains(c), "{}: sample lacks column {c}", info.id);
            }
            for h in &header {
                assert!(cols.contains(h), "{}: sample has unknown column {h}", info.id);
            }
            let out = template::generate(&template::GenerateRequest {
                template: s,
                name: info.name.into(),
                table: rows.clone(),
                today: "2026-12-09".into(),
                now: "2026-12-09 10:00".into(),
                ..Default::default()
            });
            assert!(!out[0].cells.iter().any(|c| c.v.contains("{{@")), "{}", info.id);
            let spec = spec_sheet(info.name, &get(info.id).unwrap(), Some(&rows));
            assert!(spec.cells.iter().any(|c| c.v.starts_with("{{@")), "{}", info.id);
        }
    }
}
