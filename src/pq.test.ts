import { describe, expect, it } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { Wallet, getBytes } from "ethers";
import {
  PQ_SIGNING_CONTEXT,
  bech32mDecode,
  bech32mEncode,
  isPqAddress,
  nativeTransactionId,
  pqAccountFromMnemonic,
  pqAccountFromSeed,
  signLegacyTransfer,
  signPqTransfer,
  transferSigningBytes
} from "./pq";
import { validateTransfer } from "./wallet";

// IEUM Core tests/wallet_signing_vectors.rs와 같은 값입니다(테스트용 시드·개인키).
const SEED_7_ADDRESS = "ieum1qxqacz8vcfa6qsq5n75v84f0mc3u9w50xfzxc7szsnukm4pxv45v724kam8";
const TEST_PRIVATE_KEY = `0x${"11".repeat(32)}`;
const TEST_MNEMONIC = "test test test test test test test test test test test junk";

describe("양자내성 ieum1 계정", () => {
  it("Core와 같은 ML-DSA-44 주소를 만든다", () => {
    expect(pqAccountFromSeed(new Uint8Array(32).fill(7)).address).toBe(SEED_7_ADDRESS);
    expect(isPqAddress(SEED_7_ADDRESS)).toBe(true);
    expect(isPqAddress(SEED_7_ADDRESS.slice(0, -1) + "q")).toBe(false);
    expect(isPqAddress("0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a")).toBe(false);
  });

  it("BIP-350 bech32m 벡터를 통과한다", () => {
    const { hrp, payload } = bech32mDecode("abcdef1l7aum6echk45nj3s0wdvt2fg8x9yrzpqzd3ryx");
    expect(hrp).toBe("abcdef");
    expect(bech32mEncode(hrp, payload)).toBe("abcdef1l7aum6echk45nj3s0wdvt2fg8x9yrzpqzd3ryx");
    expect(() => bech32mDecode("a1lqfn3a")).not.toThrow();
  });

  it("SEED에서 결정적으로 유도되고 0x 개인키와 독립이다", () => {
    const first = pqAccountFromMnemonic(TEST_MNEMONIC);
    expect(pqAccountFromMnemonic(`  ${TEST_MNEMONIC.toUpperCase()} `).address).toBe(first.address);
    expect(first.address.startsWith("ieum1q")).toBe(true);
    expect(first.address).toHaveLength(64);
  });

  it("ML-DSA 서명은 공개키‖서명 hex이고 ieum-v1 context로 검증된다", () => {
    const account = pqAccountFromSeed(new Uint8Array(32).fill(7));
    const tx = signPqTransfer(account, "0x00000000000000000000000000000000000000aa", 10n ** 18n, 3n);
    const bytes = getBytes(`0x${tx.signature}`);
    expect(bytes).toHaveLength(1312 + 2420);
    const message = transferSigningBytes(tx.from, tx.to, BigInt(tx.amount), BigInt(tx.fee), BigInt(tx.nonce));
    expect(ml_dsa44.verify(bytes.slice(1312), message, bytes.slice(0, 1312), { context: PQ_SIGNING_CONTEXT })).toBe(true);
    expect(ml_dsa44.verify(bytes.slice(1312), message, bytes.slice(0, 1312))).toBe(false);
    expect(tx).toMatchObject({ from: SEED_7_ADDRESS, fee: "21000", nonce: 3 });
  });

  it("0x 계정의 ieum1 송금 서명이 Core 벡터와 같다", () => {
    const from = new Wallet(TEST_PRIVATE_KEY).address;
    const tx = signLegacyTransfer(TEST_PRIVATE_KEY, from, SEED_7_ADDRESS, 10n ** 18n, 0n);
    expect(tx.from).toBe("0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a");
    expect(tx.signature).toHaveLength(258);
    expect(nativeTransactionId(tx)).toBe("0xc9c7ddd02482ab3d3bcbfc561a63418aae993038bacb2a20224514934b4160ec");
  });

  it("송금 입력 검증이 ieum1 받는 주소를 허용한다", () => {
    expect(validateTransfer(SEED_7_ADDRESS, "1")).toBe(10n ** 18n);
    expect(() => validateTransfer("ieum1qqqq", "1")).toThrow();
  });
});
