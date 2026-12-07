import { rpcCall } from "./rpc";

// IEUM Core 1.0.30.0(프로토콜 v12) 바이트당 수수료.
// 과금 바이트 = 200 + 서명 문자열 길이 + PqEvm 계약 데이터(hex) 길이.
export const BILLABLE_BASE_BYTES = 200n;
/** ML-DSA-44 공개키 1,312B + 서명 2,420B 의 hex 길이 */
export const ML_DSA44_SIGNATURE_HEX = 2n * (1_312n + 2_420n);
/** secp256k1 비압축 공개키 65B + r 32B + s 32B 의 hex 길이(옛 0x 계정의 이관 송금) */
export const LEGACY_SIGNATURE_HEX = 2n * (65n + 32n + 32n);
export const FLOOR_FEE_PER_BYTE = 1_000_000_000n;
/** v12 이전 노드·옛 규칙의 최소 수수료 */
export const LEGACY_MIN_FEE = 21_000n;
/** 제출 뒤 블록이 붐벼 요금이 올라도(꽉 찬 블록 3개 ≈ +42%) 거절되지 않도록 50%를 더 냅니다. */
const HEADROOM_NUMERATOR = 3n;
const HEADROOM_DENOMINATOR = 2n;
const BPS = 10_000n;
const MIN_EVM_GAS = 21_000n;

export type FeeQuote = {
  /** 노드가 알려 준 다음 블록 바이트당 기본 요금(wei) */
  baseFeePerByte: bigint;
  discountBps: bigint;
  /** v12가 이미 켜졌는지. 꺼져 있어도 미리 바이트 요금을 냅니다(높이 경계에서 거절 방지). */
  active: boolean;
};

type QuoteResponse = { baseFeePerByte?: string; discountBps?: number; active?: boolean };

/** 1.0.30.0 이전 노드는 ieum_feeQuote가 없으므로 바닥 요금으로 계산합니다. */
export async function fetchFeeQuote(rpcUrl: string, address: string): Promise<FeeQuote> {
  try {
    const quote = await rpcCall<QuoteResponse>(rpcUrl, "ieum_feeQuote", [{ address }]);
    const rate = BigInt(quote.baseFeePerByte ?? FLOOR_FEE_PER_BYTE.toString());
    return {
      baseFeePerByte: rate > FLOOR_FEE_PER_BYTE ? rate : FLOOR_FEE_PER_BYTE,
      discountBps: BigInt(Math.min(Math.max(quote.discountBps ?? 0, 0), 10_000)),
      active: quote.active === true
    };
  } catch {
    return { baseFeePerByte: FLOOR_FEE_PER_BYTE, discountBps: 0n, active: false };
  }
}

export function billableBytes(signatureHexLength: bigint, dataHexLength = 0n): bigint {
  return BILLABLE_BASE_BYTES + signatureHexLength + dataHexLength;
}

/** 노드 규칙과 같은 최소 수수료: ceil(바이트 × 요금 × (10000 - 할인) / 10000) */
export function minimumByteFee(bytes: bigint, quote: FeeQuote): bigint {
  const full = bytes * quote.baseFeePerByte * (BPS - quote.discountBps);
  return (full + BPS - 1n) / BPS;
}

function withHeadroom(value: bigint): bigint {
  return (value * HEADROOM_NUMERATOR + HEADROOM_DENOMINATOR - 1n) / HEADROOM_DENOMINATOR;
}

/** 일반 송금 수수료(여유분 포함). */
export function transferFee(quote: FeeQuote, signatureHexLength: bigint): bigint {
  const fee = withHeadroom(minimumByteFee(billableBytes(signatureHexLength), quote));
  return fee > LEGACY_MIN_FEE ? fee : LEGACY_MIN_FEE;
}

export const pqTransferFee = (quote: FeeQuote) => transferFee(quote, ML_DSA44_SIGNATURE_HEX);
export const legacyTransferFee = (quote: FeeQuote) => transferFee(quote, LEGACY_SIGNATURE_HEX);

/**
 * ieum1 계약 호출의 gasPrice·gasLimit.
 * 노드는 서명한 gasLimit × gasPrice 안에서 바이트 요금만큼 가스를 먼저 떼므로, 그만큼 gasLimit을 늘립니다.
 */
export function pqEvmGas(quote: FeeQuote, dataHexLength: bigint, estimatedGas: bigint): { gasPrice: bigint; gasLimit: bigint } {
  const gasPrice = withHeadroom(quote.baseFeePerByte);
  const byteFee = minimumByteFee(billableBytes(ML_DSA44_SIGNATURE_HEX, dataHexLength), { ...quote, baseFeePerByte: gasPrice });
  const reserved = (byteFee + gasPrice - 1n) / gasPrice;
  const execution = (estimatedGas * 12n) / 10n + 10_000n;
  return { gasPrice, gasLimit: reserved + (execution > MIN_EVM_GAS ? execution : MIN_EVM_GAS) };
}
