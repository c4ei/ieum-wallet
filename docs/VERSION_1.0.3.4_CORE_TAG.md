# IEUM Wallet 1.0.3.4 · Normal 내장 Core 버전 수정

## 증상
- `wallet-normal-latest` 릴리스 본문이 `IEUM Chain: v0.23.12`로, 운영 Chain(v1.0.18.0 이상)보다 훨씬 오래된 Core를 넣고 있었습니다.
- Normal 지갑 노드가 메인 노드에 붙지 않아 노드 보상 대상이 생기지 않았습니다(원인 후보 중 하나).

## 원인
`wallet-build.yml`의 `latest` 해석과 `sync-latest-chain.yml`이 `vMAJOR.MINOR.PATCH` 3자리 태그만 골랐습니다. Chain은 v1.0.x부터 `v1.0.19.0` 같은 4자리 태그를 쓰므로 마지막 3자리 태그인 `v0.23.12`가 계속 선택됐습니다.

## 수정
- 두 워크플로의 태그 패턴을 `vX.Y.Z` 또는 `vX.Y.Z.D`로 넓히고 `sort -V`로 최신을 고릅니다. 현재 결과는 `v1.0.19.0`입니다.
- `scripts/validate-ci-workflow.mjs`에 회귀 검사를 추가했습니다.

## 확인
- 릴리스 후 `wallet-normal-latest` 본문이 `IEUM Chain: v1.0.19.0`인지 확인합니다.
- Normal 지갑을 켠 뒤 내장 노드 `ieum_nodeStatus`에 `reachability`, `rewardAddress`가 보이면 새 Core입니다.

## 주의
- v0.23.12 → v1.0.19.0은 큰 변경이라 Normal 빌드 단계(SQLite 정적 링크 등)가 실패할 수 있습니다. 실패하면 릴리스 로그를 보고 고칩니다.
- 내장 Core 데이터 폴더(`core/data/client-ledger`)는 새 Core가 다시 동기화합니다.
