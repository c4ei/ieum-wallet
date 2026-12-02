# IEUM Wallet 1.0.3.5 — 내 노드 카드

## 목적
Normal 지갑을 켜 둔 사용자가 자기 노드가 네트워크에 기여하는지, 보상이 어디에 얼마나 쌓이는지 바로 볼 수 있게 합니다.

## 화면 (Normal 전용)
- 접근성: 공개 노드 / 외부 접속 불가 / 확인 중 / 알 수 없음(1.0.19.0 이전 Core)
- 외부 접속 불가면 공유기에서 UDP 7001 포트를 이 PC로 여는 안내
- Core 버전, 피어 수, 블록 높이·동기화, 외부 주소, 보상 주소
- 잠긴 적립, 오늘 적립/일일 한도, 담보 진행 막대(100 IEUM)
- 적립 소멸 예정일(마지막 적립 + 60일), 7일 안이면 경고
- 가동 시간, 연결된 피어 목록(PeerId 축약, 발신/수신, 연결 시간)
- 보상 주소 복사, 이음 탐색기(`https://iem.aah.name/address/<주소>`)에서 보기

## Light 안내 카드 (데스크톱 Light 전용)
- Normal 지갑을 켜 두면 하루 최대 0.3 IEUM이 잠긴 적립으로 쌓인다는 안내
- "Normal 지갑 내려받기" → 기본 브라우저로 `wallet-normal-latest` 릴리스 페이지

## 데이터
- `ieum_nodeStatus` (Chain 1.0.19.0+): `reachability`, `publicAddress`, `rewardAddress`
- `ieum_accrualStatus(rewardAddress)`: `locked`, `bond`, `bondRequired`, `dailyCap`, `todayUsed`, `minimumDaysToBond`, `expiresAfterEpoch`
- `ieum_peerInfo`: `peers[].peerId`, `direction`, `connectedSeconds`
- 항상 내장 Core `http://127.0.0.1:8989`에 직접 묻고 1분마다 새로고칩니다.

## 참고
- 보상 주소는 노드 전용 키(`data/keys/node_wallet.keystore`)입니다. 사용자 지갑 주소로 받는 기능은 다음 단계입니다.
- 체인·합의 변경 없음. 메인 노드 업그레이드 불필요.
