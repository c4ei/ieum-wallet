import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { sha3_256 } from "@noble/hashes/sha3.js";
import { Mnemonic, SigningKey, getBytes, hexlify, keccak256 } from "ethers";

// IEUM Core src/pq.rs와 반드시 같아야 하는 값들입니다.
export const PQ_ADDRESS_HRP = "ieum";
export const PQ_SIGNING_CONTEXT = new TextEncoder().encode("ieum-v1");
const ADDRESS_DOMAIN = new TextEncoder().encode("IEUM-PQ-ADDR-V1");
const ML_DSA_44_VERSION = 1;
const SEED_DOMAIN = new TextEncoder().encode("IEUM-PQ-WALLET-SEED-V1");
export const NATIVE_TRANSFER_FEE = 21_000n;
const EVM_ALIAS_DOMAIN = new TextEncoder().encode("IEUM-PQ-EVM-V1");
const ACTION_DOMAIN = new TextEncoder().encode("IEUM-TX-ACTION-V1");
const PQ_EVM_ACTION_TAG = 10;
/** Core 프로토콜 v11부터 ieum1 계정이 계약을 부를 수 있습니다. */
export const PQ_EVM_PROTOCOL_VERSION = 11;

export interface PqAccount {
  address: string;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface NativeTransfer {
  from: string;
  to: string;
  amount: string;
  fee: string;
  nonce: number;
  signature: string;
}

/**
 * BIP-39 SEED에서 ML-DSA-44 계정을 만듭니다.
 * secp256k1 개인키가 아니라 BIP-39 seed에서 바로 유도하므로, 양자 공격으로 0x 개인키가 드러나도 ieum1 키는 알 수 없습니다.
 */
export function pqAccountFromMnemonic(phrase: string): PqAccount {
  const normalized = phrase.trim().toLowerCase().replace(/\s+/g, " ");
  const bip39Seed = getBytes(Mnemonic.fromPhrase(normalized).computeSeed());
  return pqAccountFromSeed(hmac(sha512, SEED_DOMAIN, bip39Seed).slice(0, 32));
}

export function pqAccountFromSeed(seed: Uint8Array): PqAccount {
  if (seed.length !== 32) throw new Error("ML-DSA seed는 32바이트여야 합니다.");
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  return { address: pqAddress(publicKey), publicKey, secretKey };
}

export function pqAddress(publicKey: Uint8Array): string {
  if (publicKey.length !== 1312) throw new Error("ML-DSA-44 공개키 길이가 잘못되었습니다.");
  const hash = sha3_256(concat(ADDRESS_DOMAIN, Uint8Array.of(ML_DSA_44_VERSION), publicKey));
  return bech32mEncode(PQ_ADDRESS_HRP, concat(Uint8Array.of(ML_DSA_44_VERSION), hash));
}

export function isPqAddress(value: string): boolean {
  try {
    const { hrp, payload } = bech32mDecode(value.trim());
    return hrp === PQ_ADDRESS_HRP && payload.length === 33 && (payload[0] === 1 || payload[0] === 2);
  } catch {
    return false;
  }
}

/** Core `Transaction::signing_bytes`와 같은 순서의 송금 서명 바이트입니다. */
export function transferSigningBytes(from: string, to: string, amount: bigint, fee: bigint, nonce: bigint): Uint8Array {
  return concat(text(from), text(to), u128(amount), u128(fee), u64(nonce));
}

export function signPqTransfer(account: PqAccount, to: string, amount: bigint, nonce: bigint, fee = NATIVE_TRANSFER_FEE): NativeTransfer {
  const message = transferSigningBytes(account.address, to, amount, fee, nonce);
  const signature = ml_dsa44.sign(message, account.secretKey, { context: PQ_SIGNING_CONTEXT });
  return nativeTransfer(account.address, to, amount, fee, nonce, hexlify(concat(account.publicKey, signature)).slice(2));
}

/** 0x 계정이 ieum1 주소로 보낼 때 쓰는 IEUM 네이티브 secp256k1 서명(공개키 65 ‖ r ‖ s)입니다. */
export function signLegacyTransfer(privateKey: string, from: string, to: string, amount: bigint, nonce: bigint, fee = NATIVE_TRANSFER_FEE): NativeTransfer {
  const key = new SigningKey(privateKey);
  const message = transferSigningBytes(from.toLowerCase(), to, amount, fee, nonce);
  const signed = key.sign(sha256(message));
  const signature = hexlify(concat(getBytes(key.publicKey), getBytes(signed.r), getBytes(signed.s))).slice(2);
  return nativeTransfer(from.toLowerCase(), to, amount, fee, nonce, signature);
}

/** Core 거래 ID: sha256(signing_bytes ‖ signature 문자열). */
export function nativeTransactionId(tx: NativeTransfer): string {
  const message = transferSigningBytes(tx.from, tx.to, BigInt(tx.amount), BigInt(tx.fee), BigInt(tx.nonce));
  return `0x${hexlify(sha256(concat(message, new TextEncoder().encode(tx.signature)))).slice(2)}`;
}

/**
 * ieum1 계정이 계약 안에서 쓰는 0x 주소(msg.sender)입니다. Core `pq::pq_evm_address`와 같습니다.
 * keccak256("IEUM-PQ-EVM-V1" ‖ 주소 버전 ‖ 주소 해시)의 뒤 20바이트이며 대응하는 0x 개인키는 없습니다.
 */
export function pqEvmAddress(address: string): string {
  const { hrp, payload } = bech32mDecode(address.trim());
  if (hrp !== PQ_ADDRESS_HRP || payload.length !== 33) throw new Error("ieum1 주소가 아닙니다.");
  return `0x${keccak256(concat(EVM_ALIAS_DOMAIN, payload)).slice(-40)}`;
}

export interface PqEvmTransaction {
  from: string;
  to: string;
  amount: string;
  fee: string;
  nonce: number;
  action: { type: "pq_evm"; data: string; gas_limit: number; gas_price: number };
  signature: string;
}

/** Core `Transaction::signing_bytes`의 PqEvm 거래 바이트입니다. */
export function pqEvmSigningBytes(tx: Omit<PqEvmTransaction, "signature">): Uint8Array {
  const { data, gas_limit: gasLimit, gas_price: gasPrice } = tx.action;
  return concat(
    transferSigningBytes(tx.from, tx.to, BigInt(tx.amount), BigInt(tx.fee), BigInt(tx.nonce)),
    ACTION_DOMAIN,
    Uint8Array.of(PQ_EVM_ACTION_TAG),
    text(data),
    u64(BigInt(gasLimit)),
    u64(BigInt(gasPrice))
  );
}

/**
 * ieum1 계정의 계약 호출(to=계약 0x 주소) 또는 배포(to="")에 서명합니다.
 * fee는 gasLimit × gasPrice로 정해지며 쓰지 않은 가스는 돌려받습니다.
 */
export function signPqEvmCall(
  account: PqAccount,
  to: string,
  value: bigint,
  data: string,
  gasLimit: bigint,
  gasPrice: bigint,
  nonce: bigint
): PqEvmTransaction {
  const hex = data.toLowerCase().replace(/^0x/, "");
  if (!/^([0-9a-f]{2})*$/.test(hex)) throw new Error("calldata가 올바른 hex가 아닙니다.");
  if (to !== "" && !/^0x[0-9a-f]{40}$/.test(to.toLowerCase())) throw new Error("계약 주소 형식이 올바르지 않습니다.");
  if (gasLimit <= 0n || gasLimit > 30_000_000n) throw new Error("gasLimit 범위를 벗어났습니다.");
  if (gasPrice < 0n || gasPrice > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("gasPrice 범위를 벗어났습니다.");
  if (nonce > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("nonce가 너무 큽니다.");
  const unsigned = {
    from: account.address,
    to: to.toLowerCase(),
    amount: value.toString(),
    fee: (gasLimit * gasPrice).toString(),
    nonce: Number(nonce),
    action: { type: "pq_evm" as const, data: hex, gas_limit: Number(gasLimit), gas_price: Number(gasPrice) }
  };
  const signature = ml_dsa44.sign(pqEvmSigningBytes(unsigned), account.secretKey, { context: PQ_SIGNING_CONTEXT });
  return { ...unsigned, signature: hexlify(concat(account.publicKey, signature)).slice(2) };
}

export function pqEvmTransactionId(tx: PqEvmTransaction): string {
  return `0x${hexlify(sha256(concat(pqEvmSigningBytes(tx), new TextEncoder().encode(tx.signature)))).slice(2)}`;
}

/** 노드 보상 연결(reward_link.json)용 ML-DSA 서명입니다. 메시지는 Core `reward_link::registration_message`와 같습니다. */
export function signPqMessage(account: PqAccount, message: Uint8Array): string {
  const signature = ml_dsa44.sign(message, account.secretKey, { context: PQ_SIGNING_CONTEXT });
  return hexlify(concat(account.publicKey, signature)).slice(2);
}

function nativeTransfer(from: string, to: string, amount: bigint, fee: bigint, nonce: bigint, signature: string): NativeTransfer {
  if (nonce > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("nonce가 너무 큽니다.");
  return { from, to, amount: amount.toString(), fee: fee.toString(), nonce: Number(nonce), signature };
}

function text(value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  return concat(u64(BigInt(bytes.length)), bytes);
}

function u64(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value);
  return out;
}

function u128(value: bigint): Uint8Array {
  if (value < 0n || value >= 1n << 128n) throw new Error("금액 범위를 벗어났습니다.");
  return concat(u64(value >> 64n), u64(value & 0xffff_ffff_ffff_ffffn));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M_CONST = 0x2bc830a3;

function polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i += 1) if ((top >>> i) & 1) chk ^= gen[i];
  }
  return chk >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const codes = [...hrp].map(char => char.charCodeAt(0));
  return [...codes.map(code => code >> 5), 0, ...codes.map(code => code & 31)];
}

function convertBits(data: Uint8Array | number[], from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const max = (1 << to) - 1;
  for (const value of data) {
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & max);
    }
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & max);
  else if (!pad && (bits >= from || ((acc << (to - bits)) & max))) throw new Error("bech32m 패딩 오류");
  return out;
}

export function bech32mEncode(hrp: string, payload: Uint8Array): string {
  const data = convertBits(payload, 8, 5, true);
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ BECH32M_CONST;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map(value => CHARSET[value]).join("")}`;
}

export function bech32mDecode(value: string): { hrp: string; payload: Uint8Array } {
  if (value !== value.toLowerCase() && value !== value.toUpperCase()) throw new Error("bech32m 대소문자 혼용");
  const lower = value.toLowerCase();
  const split = lower.lastIndexOf("1");
  if (split < 1 || split + 7 > lower.length || lower.length > 90) throw new Error("bech32m 형식 오류");
  const hrp = lower.slice(0, split);
  const data = [...lower.slice(split + 1)].map(char => {
    const index = CHARSET.indexOf(char);
    if (index < 0) throw new Error("bech32m 문자 오류");
    return index;
  });
  if (polymod([...hrpExpand(hrp), ...data]) !== BECH32M_CONST) throw new Error("bech32m 체크섬 오류");
  return { hrp, payload: Uint8Array.from(convertBits(data.slice(0, -6), 5, 8, false)) };
}
