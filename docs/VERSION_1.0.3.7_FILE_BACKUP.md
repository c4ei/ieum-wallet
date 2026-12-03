# 1.0.3.7 내 파일 백업 (Normal 전용, 베타)

## 무엇이 바뀌나

- 이음 서비스 탭 아래에 **내 파일 백업** 카드가 생깁니다. Light 지갑에는 없습니다.
- 내장 Core(127.0.0.1:8989)의 RPC를 씁니다. Core가 S4-1 이전 버전이면 안내 문구만 나옵니다.
  - `ieum_storagePrepare` / `ieum_storagePrepareStatus`: 암호화·조각 준비
  - `ieum_storageUpload`: 계약 확정 뒤 제공자 3곳에 올리기
  - `ieum_storageRestore`: 복원
  - `ieum_storageTransfers` / `ieum_storageForgetLocal`: 진행 상태, PC 준비본 삭제
  - `ieum_storageMarket`: 제공자·계약 조회

## 흐름

1. **백업할 파일 선택:** Core가 암호화한다. 원래 파일 이름도 암호문 안에만 둔다.
2. **보관 기간 입력:** 예치금이 표시된다.
3. **계약하고 올리기 → 예치 확인:** `storage-deal:<root>:<크기>:<일수>:<제공자 3곳>` 거래가 확정되면 올리기가 시작된다.
4. **목록에서 관리:**
   - 복원한다(폴더를 고르면 같은 이름이 있을 때 번호를 붙인다).
   - 남은 예치금을 받는다(종료 + 2일 뒤).

## 보안

- 저장 키는 `sha256("ieum-storage-master-v1:" ‖ 개인키)`다. 같은 SEED면 다른 PC에서도 복원된다.
- 키는 localhost Core에만 넘기며 Core는 키를 저장하지 않는다.
- 제공자·검증자는 암호문만 본다. 키가 틀리면 복원이 실패한다.
- 이 키 규칙을 바꾸면 이전 백업을 복원할 수 없으므로 바꾸지 않는다.

## 검증

- `src/backup.test.ts`: 키 결정성, 가격, 제공자 선택(대역·담보·용량·자기 자신 제외), calldata, 계약 찾기, 진행률 표시를 검사한다.
- Core 쪽 종단 시험(ieum-chain `docs/STORAGE_SERVICE_DESIGN.md` S4-1)에서 올리기·복원·자동 복구를 확인했다.
