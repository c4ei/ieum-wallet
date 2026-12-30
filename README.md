# IEUM Wallet v1.0.8.0

> **지금 받을 수 있는 것 (2026-12-30)**
> - Windows·Ubuntu: [Normal 1.0.8.0 릴리스](https://github.com/c4ei/ieum-wallet/releases) (체인 v12 바이트당 수수료 대응). 1.0.7.0 이하는 v12 이후 송금이 거절되니 꼭 올려 주세요.
> - Android: 공개 릴리스에 있는 APK(v0.0.9.1)는 양자내성 전환 이전 버전이라 **지금 체인에서는 쓸 수 없습니다.** 최신 Light APK는 CI 빌드 산출물로만 있고 정식 배포 전입니다. 휴대폰에서는 웹 지갑 <https://iem.aah.name/wallet>을 쓰세요.
> - 브라우저: [이음 지갑 크롬 확장](https://github.com/c4ei/ieum-extension)

> **양자내성 계정(ieum1) 지원** — 같은 12단어 SEED에서 FIPS 204 ML-DSA-44 계정을 만들어, 양자 컴퓨터로도 서명을 위조할 수 없는 `ieum1…` 주소로 보관·송금합니다. 자세한 내용은 [`docs/VERSION_1.0.4.0_PQ_ACCOUNT.md`](docs/VERSION_1.0.4.0_PQ_ACCOUNT.md).

노드 보상을 내 지갑 주소로 받는 연결(Core 1.0.20.0+)은 Normal 지갑 내 노드 카드에서 할 수 있습니다. 보안 검토는 Chain 저장소 `docs/VERSION_1.0.20.0_REWARD_LINK.md` 참고.

Normal 지갑의 "내 노드" 카드(공개 노드 여부, 보상 주소, 잠긴 적립·담보 진행)는 [`docs/VERSION_1.0.3.5_MY_NODE.md`](docs/VERSION_1.0.3.5_MY_NODE.md),

Normal 지갑 내장 Core를 최신 4자리 Chain 태그(v1.0.19.0)로 바로잡은 내용은 [`docs/VERSION_1.0.3.4_CORE_TAG.md`](docs/VERSION_1.0.3.4_CORE_TAG.md),
파일 공증과 안전거래(에스크로)를 지갑 안에서 바로 쓰는 "이음 서비스" 탭은 [`docs/VERSION_1.0.3.3_SERVICES.md`](docs/VERSION_1.0.3.3_SERVICES.md),
`.ieum` 이름으로 보내기와 이음 탐색기 바로가기는 [`docs/VERSION_1.0.3.2_IEUM_NAMES.md`](docs/VERSION_1.0.3.2_IEUM_NAMES.md),
암호화 금고 파일 백업·SEED 재확인·비밀번호 변경과 안전 초기화는
[`docs/VERSION_1.0.3.1_VAULT_RECOVERY_AND_PASSWORD.md`](docs/VERSION_1.0.3.1_VAULT_RECOVERY_AND_PASSWORD.md)를 참고하세요.

https://github.com/c4ei/ieum-wallet

`ieum-chain` 메인넷(Chain ID `21004`)용 Tauri 2 지갑입니다.

> 공식 메인넷 Genesis hash를 확인한 노드에만 연결합니다. SEED와 개인키는 누구에게도 전달하지 마세요.

## 구현 기능

- BIP-39 12단어 SEED로 신규 지갑 생성
- SEED 또는 secp256k1 Private Key 복원
- Ethereum 호환 주소와 `m/44'/60'/0'/0/0` 파생
- 비밀번호 기반 AES-256-GCM 로컬 암호화 보관
- 암호화 `.aahvault` 파일 내보내기·비밀번호/주소 검증 가져오기
- 신규·SEED 복원 시 무작위 3단어 백업 재확인
- 지갑 비밀번호 변경, 반복 실패 지연, 비밀번호·주소 확인 안전 초기화
- IEUM 잔액 및 nonce 확인
- EIP-155 legacy raw transaction 로컬 서명·전송
- IEUM Cold Wallet용 서명 전 거래 JSON 저장
- 콜드월렛 서명 결과의 발신자·수신자·금액·nonce·수수료 대조 후 전송
- 내 주소 QR 표시
- IEUM RPC 주소 및 Chain ID 검증
- 반응형 PC·모바일 화면
- 서버 시각 기준 4시간 광고 보상 화면과 API 계약
- 친구 주소록, 그룹과 초대 코드
- 그룹 구성원별 순차 송금
- 처음 사용 안내·닉네임·선택 이메일 프로필
- 송금 최종 확인과 내 주소 복사
- PC에서는 IPC 권한이 분리된 `aah.name` 전용 웹 창
- Android/iOS에서는 `aah.name`을 시스템 기본 브라우저로 열어 지갑과 분리
- TRON·Solana·BSC USDT 입금주소 발급
- USDT 입금 확인 → IEUM 견적·교환 → 현재 IEUM 지갑 출금의 3단계 간편 교환
- 재단 서비스 수수료·출금 비용·최소 수령액을 분리한 견적 표시
- 허용된 `cex.aah.name` 간편교환 API만 호출하는 Tauri 프록시
- 최신 정식 `ieum-chain` 기반 peer 간 1:1 종단간 암호화 채팅과 운영 상태 검증
- 방장 1명, 부방장 여러 명, 청중 여러 명으로 구성되는 1:n 채팅방
- AES-256-GCM 메시지 암호화와 90초 전달 유효시간
- 채팅 내용의 블록·원장·서버 DB 미저장
- WebRTC 1:1 음성·영상 통화와 DTLS-SRTP 미디어 보호
- 카메라·마이크 사용 전 운영체제 권한 요청
- 운영 STUN/TURN JSON 설정과 TURN 단기 자격증명 지원
- 통화 내용과 분리된 로컬 JSONL 감사 메타데이터
- 5·15·30분 미사용 자동 잠금과 백그라운드 전환 즉시 잠금
- 지갑 키 기반 AES-256-GCM 친구·그룹 주소록 암호화
- 최근 200건 통화 감사 기록의 기기 내 조회·삭제

## 빠른 실행

```bash
npm install
npm run tauri dev
```

채팅과 송금을 사용하려면 호환되는 최신 정식 `ieum-chain` 노드를 P2P와 localhost JSON-RPC 포트로 실행해야 합니다. Normal 릴리스는 지갑 태그(`vX.Y.Z.D`)를 올릴 때 그 시점의 최신 Core 릴리스를 넣어 빌드합니다. Core만 새로 나오면 지갑 버전을 올려 다시 태그해야 합니다.

```bash
cargo run -- --port 7001 --rpc-port 8545
```

친구 등록 시 지갑 주소와 해당 노드 로그에 표시되는 `12D3KooW...` PeerId를 함께
입력합니다. 채팅방 보안 키는 지갑 채팅 화면에서 생성하고, 상대방과 직접 만나거나
이미 확인된 별도 경로로 전달해야 합니다. 보안 키를 같은 채팅방 안에서 보내면 안 됩니다.
설치와 상세 테스트는 [`docs/TESTING.md`](docs/TESTING.md)를 참고하세요.

## 문서

- [`docs/VERSION_0.0.1.1.md`](docs/VERSION_0.0.1.1.md): 이번 버전 작업·특이점·남은 일
- [`docs/VERSION_1.0.3.3_SERVICES.md`](docs/VERSION_1.0.3.3_SERVICES.md): 이음 서비스 탭(파일 공증·안전거래)
- [`docs/VERSION_1.0.3.1_VAULT_RECOVERY_AND_PASSWORD.md`](docs/VERSION_1.0.3.1_VAULT_RECOVERY_AND_PASSWORD.md): 금고 파일 백업·SEED 확인·비밀번호와 초기화
- [`docs/VERSION_0.0.2.1.md`](docs/VERSION_0.0.2.1.md): 4시간 광고 보상과 서버 계약
- [`docs/VERSION_0.0.3.1.md`](docs/VERSION_0.0.3.1.md): 친구·그룹·초대·그룹 송금
- [`docs/VERSION_0.0.3.2.md`](docs/VERSION_0.0.3.2.md): 사용자 친화 UI와 IEUM 사이트 창
- [`docs/VERSION_0.0.3.3.md`](docs/VERSION_0.0.3.3.md): 플랫폼 분기와 설치·빌드 안내
- [`docs/VERSION_0.0.4.1.md`](docs/VERSION_0.0.4.1.md): USDT 간편교환과 재단 수익·준비금 정책
- [`docs/INSTALL.md`](docs/INSTALL.md): Windows·Linux·Android·iOS 설치와 빌드
- [`docs/CHAIN_0.0.6.1_REQUIREMENTS.md`](docs/CHAIN_0.0.6.1_REQUIREMENTS.md): 체인 보강 요구사항
- [`docs/TESTING.md`](docs/TESTING.md): 초보자용 실행·테스트 절차
- [`docs/SECURITY.md`](docs/SECURITY.md): 키 보관과 보안 한계
- [`docs/ROADMAP.md`](docs/ROADMAP.md): 광고 보상·친구·그룹 개발 순서
- [`docs/VERSION_0.0.5.0.md`](docs/VERSION_0.0.5.0.md): 1:1·1:n 암호화 채팅과 보안 한계
- [`docs/VERSION_0.0.6.0.md`](docs/VERSION_0.0.6.0.md): WebRTC 화상통화, STUN/TURN 운영, 별도 감사
- [`docs/VERSION_0.0.7.0.md`](docs/VERSION_0.0.7.0.md): 자동 잠금, 주소록 암호화, 감사 기록 관리
- [`docs/VERSION_0.0.10.11.md`](docs/VERSION_0.0.10.11.md): 다중 RPC 장애조치, 운영망 재검증, Explorer 연결과 데스크톱 빌드 수정
- [`docs/VERSION_0.0.10.12.md`](docs/VERSION_0.0.10.12.md): 8자리 IEUM 수량 표시와 릴리스 파일명 수정
- [`docs/VERSION_0.0.10.20.md`](docs/VERSION_0.0.10.20.md): 선택형 통신 수신, 발신자 검증, 로그인 포커스와 latest 릴리스 정리
- [`docs/VERSION_0.0.10.21.md`](docs/VERSION_0.0.10.21.md): IEUM Cold Wallet 오프라인 서명 연동과 안전한 Raw Transaction 전송
- [`docs/VERSION_0.0.10.23.md`](docs/VERSION_0.0.10.23.md): macOS 설치 파일, 앱 업데이트와 latest 태그 자동 관리
- [`docs/VERSION_0.0.10.25_PENDING_TRANSACTION_FIX.md`](docs/VERSION_0.0.10.25_PENDING_TRANSACTION_FIX.md): 전송 금액 고정, mempool 처리 중 표시와 재전송 방지
- [`docs/VERSION_1.0.1.1_SAFE_TRANSACTION_RECOVERY.md`](docs/VERSION_1.0.1.1_SAFE_TRANSACTION_RECOVERY.md): 안전한 재전송·유실 판정·단일 버전 관리
- [`docs/VERSION_0.0.10.26_NONCE_AND_DUPLICATE_GUARD.md`](docs/VERSION_0.0.10.26_NONCE_AND_DUPLICATE_GUARD.md): pending nonce와 중복 제출 방지

## 폴더 구조

```text
src/                 React/TypeScript 화면, 지갑, 암호화, RPC
src-tauri/           Rust 기반 로컬 파일·RPC 프록시
docs/                버전별 작업과 테스트 문서
```

Ubuntu에서 처음 빌드할 때 필요한 GUI 패키지는
[`docs/TESTING.md`](docs/TESTING.md)에 정리되어 있습니다.
