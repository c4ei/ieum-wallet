# IEUM Wallet 1.0.4.0 — 양자내성 계정(ieum1)

## 무엇이 바뀌나

- 지갑 화면에 **양자내성 계정 (ieum1)** 카드가 생깁니다. 같은 12단어 SEED에서 만들어지므로 따로 백업할 필요가 없습니다.
- **0x 잔액 전부 ieum1로 옮기기**: 버튼 하나로 0x 잔액(수수료 21,000 최소 단위 제외)을 내 ieum1 주소로 옮깁니다.
- ieum1 계정에서 0x·ieum1 주소로 보낼 수 있습니다. 기본 "IEUM 보내기"에도 ieum1 주소를 넣을 수 있습니다.
- 0x 계정과 MetaMask는 계속 쓸 수 있습니다. 다만 Core 프로토콜 v10(일몰, 높이 미정)부터 secp256k1 서명 거래는 받지 않으므로 미리 옮겨 두는 것을 권장합니다.

## 키 유도

```
bip39Seed = BIP-39 seed(12단어, 빈 passphrase)
pqSeed    = HMAC-SHA512(key="IEUM-PQ-WALLET-SEED-V1", bip39Seed)[0..32]
(pk, sk)  = ML-DSA-44.KeyGen(pqSeed)          # FIPS 204, 결정적
address   = bech32m("ieum", 0x01 ‖ SHA3-256("IEUM-PQ-ADDR-V1" ‖ 0x01 ‖ pk))
```

- secp256k1(0x) 개인키에서 만들지 않습니다. 양자 컴퓨터가 공개된 0x 공개키에서 개인키를 계산해도, 단방향 HMAC 너머의 BIP-39 seed와 ieum1 키는 알 수 없습니다.
- 개인키만 가져온 금고(SEED 없음)는 ieum1 계정을 만들지 않습니다. 새 SEED 지갑을 만들어 옮겨 주세요.

## 거래 형식 (IEUM Core 1.0.24.0, `ieum_sendSignedTransaction`)

```
signing_bytes = u64be(len(from)) ‖ from ‖ u64be(len(to)) ‖ to ‖ u128be(amount) ‖ u128be(fee) ‖ u64be(nonce)
ieum1 서명     = hex(pk 1312B ‖ ML-DSA-44.Sign(sk, signing_bytes, ctx="ieum-v1") 2420B)
0x 서명        = hex(비압축 공개키 65B ‖ r 32B ‖ s 32B), ECDSA-secp256k1(SHA-256(signing_bytes)), low-S
거래 ID        = sha256(signing_bytes ‖ signature 문자열)
```

## 검증

- 지갑 `src/pq.test.ts`와 Core `tests/wallet_signing_vectors.rs`가 같은 테스트 벡터(시드 `[7;32]`, 테스트 개인키 `0x11…11`)를 씁니다. Core가 지갑 서명을 그대로 검증하고 거래 ID도 일치합니다.
- 구현: `@noble/post-quantum` 0.7.1(ML-DSA), `@noble/hashes` 2.4.0(SHA3·HMAC). 서명마다 난수를 섞는 hedged 서명입니다.

## 알려진 한계

- ieum1 송금은 서명이 약 3.7KB라 0x 송금보다 큽니다. 수수료는 현재 정액(21,000 최소 단위)입니다.
- 그룹 송금·계약 호출·스왑은 아직 0x 계정으로만 합니다(EVM 거래는 20바이트 주소만 담을 수 있음).
- 이 기기 송금 기록의 "다시 보내기"는 0x→0x 거래에만 있습니다.
