//! Dev helper: prints built-in templates, their scan info and a sample generation as JSON
//! (used by scripts/screenshots.mjs to mock the backend in a browser).
use std::collections::HashMap;

use rustsheet_lib::{builtin, template};

fn main() {
    let mut out = serde_json::Map::new();
    let list: Vec<_> = builtin::LIST
        .iter()
        .map(|b| serde_json::json!({"id": b.id, "name": b.name, "description": b.description, "builtin": true}))
        .collect();
    out.insert("list".into(), list.into());
    let mut sheets = serde_json::Map::new();
    let mut infos = serde_json::Map::new();
    for b in builtin::LIST {
        let s = builtin::get(b.id).unwrap();
        infos.insert(b.id.into(), serde_json::to_value(template::scan(&s)).unwrap());
        sheets.insert(b.id.into(), serde_json::to_value(&s).unwrap());
    }
    out.insert("sheets".into(), sheets.into());
    out.insert("infos".into(), infos.into());
    let table: Vec<Vec<String>> = [
        "서버명,환경,OS,CPU,메모리,디스크,IP,비고",
        "mes-was01,운영,RHEL 9.4,8,32,200,10.10.1.11,WAS (Tomcat)",
        "mes-was02,운영,RHEL 9.4,8,32,200,10.10.1.12,WAS (Tomcat)",
        "mes-db01,운영,Rocky 9.4,16,128,2000,10.10.2.21,PostgreSQL 16",
        "mes-batch01,검증,RHEL 9.4,4,16,100,10.20.1.31,배치",
    ]
    .iter()
    .map(|l| l.split(',').map(String::from).collect())
    .collect();
    let req = template::GenerateRequest {
        template: builtin::get("server-resource").unwrap(),
        name: "서버 자원 신청서".into(),
        values: HashMap::from([
            ("문서번호".into(), "INFRA-2026-1209".into()),
            ("신청자".into(), "홍길동".into()),
            ("부서".into(), "생산정보팀".into()),
            ("연락처".into(), "내선 1234".into()),
            ("신청일".into(), "2026-12-09".into()),
            ("시스템명".into(), "MES 고도화".into()),
            ("구분".into(), "신규".into()),
            ("사용목적".into(), "MES 2차 오픈 운영 서버".into()),
            ("사용기간".into(), "상시".into()),
            ("희망완료일".into(), "2026-12-20".into()),
            ("비용부서".into(), "생산정보팀".into()),
            ("요청사항".into(), "- 백업 정책: 일 1회 전체 백업\n- 모니터링(Zabbix) 등록 요청\n- WAS 2대는 L4 부하 분산 구성".into()),
        ]),
        table,
        min_rows: 0,
        per_row: false,
        name_column: None,
        today: "2026-12-09".into(),
        now: "2026-12-09 10:00".into(),
    };
    out.insert("generated".into(), serde_json::to_value(template::generate(&req)).unwrap());
    println!("{}", serde_json::Value::Object(out));
}
