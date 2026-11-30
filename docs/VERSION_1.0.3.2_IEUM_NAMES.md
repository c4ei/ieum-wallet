# 1.0.3.2 .ieum 이름으로 보내기

## 사용자

- 받는 주소 칸에 `friend.ieum`처럼 이름을 넣어도 됩니다.
- 최종 확인 창에 **받는 이름**과 **실제 주소**가 함께 나옵니다. 주소까지 확인한 뒤 보내세요.
- 등록되지 않았거나 만료된 이름이면 보내기 전에 막습니다.
- 내 주소에 대표 이름을 정해 두면 잔액 카드에 이름이 보입니다(이름 구매·대표 설정은 https://iem.aah.name/names 또는 웹 지갑).
- IEUM 사이트 탭에서 배우기·출석·이름·투명성·개발 놀이터를 별도 창으로 열 수 있습니다.

## 구현

| 항목 | 내용 |
|---|---|
| 이름 계약 | `0x0336E6A1ff78F930aCB6Abd87783A27F50e6B97f` (Chain ID 21004) |
| 조회 | `resolve(string)`, `nameOf(address)` 를 지갑이 genesis·Chain ID 를 검증한 같은 RPC 로 `eth_call` |
| 서버 의존 | 없음. Manager API 를 거치지 않으므로 서버가 이름→주소를 바꿔치기할 수 없음 |
| 입력 규칙 | `.ieum` 으로 끝날 때만 이름으로 해석, 영문 소문자·숫자·하이픈 3~32자 |
| 창 열기 | Rust `open_ieum_page` 는 `learn/checkin/names/transparency/dev` 다섯 경로만 허용, 원격 창은 IPC 권한 없음 |

## 검증

- `src/names.test.ts`: 이름 해석, 주소 입력 미조회, 미등록 이름 차단, 대표 이름 조회 실패 시 null
- 운영 계약에 `resolve("claude-test-01")` → `0x2e26…0Ff4`, `nameOf` 역조회 일치 확인
- Rust `ieum_pages_are_allowlisted`: 허용 목록 밖(`admin`, `../admin`, 빈 값) 거부
