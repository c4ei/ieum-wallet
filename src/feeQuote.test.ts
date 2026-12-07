import { describe, expect, it, vi } from "vitest";
import { Wallet } from "ethers";
import { pqAccountFromSeed, signLegacyTransfer, signPqEvmCall, signPqTransfer } from "./pq";

vi.mock("./rpc", () => ({ rpcCall: vi.fn() }));
import { rpcCall } from "./rpc";
import {
  FLOOR_FEE_PER_BYTE,
  LEGACY_SIGNATURE_HEX,
  ML_DSA44_SIGNATURE_HEX,
  billableBytes,
  fetchFeeQuote,
  legacyTransferFee,
  minimumByteFee,
  pqEvmGas,
  pqTransferFee,
  type FeeQuote
} from "./feeQuote";

const floor: FeeQuote = { baseFeePerByte: FLOOR_FEE_PER_BYTE, discountBps: 0n, active: true };
const PQ_TO = "ieum1qxqacz8vcfa6qsq5n75v84f0mc3u9w50xfzxc7szsnukm4pxv45v724kam8";

describe("v12 바이트당 수수료", () => {
  it("서명 길이 상수가 실제 서명과 같다(노드 과금 바이트와 일치)", () => {
    const account = pqAccountFromSeed(new Uint8Array(32).fill(3));
    expect(BigInt(signPqTransfer(account, PQ_TO, 1n, 0n).signature.length)).toBe(ML_DSA44_SIGNATURE_HEX);
    const key = new Wallet(`0x${"11".repeat(32)}`);
    const legacy = signLegacyTransfer(key.privateKey, key.address, PQ_TO, 1n, 0n);
    expect(BigInt(legacy.signature.length)).toBe(LEGACY_SIGNATURE_HEX);
  });

  it("최소 수수료에 50% 여유를 더하고 할인을 반영한다", () => {
    expect(billableBytes(ML_DSA44_SIGNATURE_HEX)).toBe(7_664n);
    expect(minimumByteFee(7_664n, floor)).toBe(7_664n * FLOOR_FEE_PER_BYTE);
    expect(pqTransferFee(floor)).toBe(11_496n * FLOOR_FEE_PER_BYTE);
    expect(legacyTransferFee(floor)).toBe(687n * FLOOR_FEE_PER_BYTE);
    expect(minimumByteFee(3n, { baseFeePerByte: 10n, discountBps: 2_500n, active: true })).toBe(23n);
  });

  it("계약 호출은 바이트 요금만큼 가스를 더 잡고 서명 범위를 지킨다", () => {
    const data = "ab".repeat(100);
    const { gasPrice, gasLimit } = pqEvmGas(floor, BigInt(data.length), 50_000n);
    expect(gasPrice).toBe(1_500_000_000n);
    const nodeByteFee = minimumByteFee(billableBytes(ML_DSA44_SIGNATURE_HEX, BigInt(data.length)), floor);
    const reserved = (nodeByteFee + gasPrice - 1n) / gasPrice;
    expect(gasLimit - reserved).toBeGreaterThanOrEqual(70_000n);
    const account = pqAccountFromSeed(new Uint8Array(32).fill(3));
    const signed = signPqEvmCall(account, `0x${"cc".repeat(20)}`, 0n, data, gasLimit, gasPrice, 0n);
    expect(BigInt(signed.fee)).toBe(gasLimit * gasPrice);
  });

  it("ieum_feeQuote가 없는 옛 노드는 바닥 요금으로 계산한다", async () => {
    vi.mocked(rpcCall).mockRejectedValueOnce(new Error("Method not found"));
    expect(await fetchFeeQuote("http://node", "ieum1x")).toEqual({ ...floor, active: false });
    vi.mocked(rpcCall).mockResolvedValueOnce({ baseFeePerByte: "2000000000", discountBps: 5_000, active: true });
    expect(await fetchFeeQuote("http://node", "ieum1x")).toEqual({ baseFeePerByte: 2_000_000_000n, discountBps: 5_000n, active: true });
  });
});
