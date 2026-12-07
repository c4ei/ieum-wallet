import { Interface, ZeroAddress, getAddress, isAddress } from "ethers";

// IEUM 이름 서비스(.ieum) 계약. 조회는 지갑이 이미 Chain ID·genesis 를 검증한 RPC 로 eth_call 만 합니다.
export const NAMES_CONTRACT = "0x0Fd7daEe9Acaa687f2342651dCf08125F705505e";
export const NAME_PATTERN = /^(?!-)[a-z0-9-]{3,32}(?<!-)$/;

const names = new Interface([
  "function resolve(string name) view returns (address)",
  "function nameOf(address account) view returns (string)"
]);

export type EthCall = (to: string, data: string) => Promise<string>;
export interface Recipient {
  address: string;
  name?: string;
}

/** "Friend.ieum" → "friend". 주소나 .ieum 이 아닌 입력은 null. */
export function parseIeumName(input: string): string | null {
  const value = input.trim().toLowerCase();
  if (!value.endsWith(".ieum")) return null;
  const name = value.slice(0, -".ieum".length);
  if (!NAME_PATTERN.test(name)) throw new Error("이름은 영문 소문자·숫자·하이픈 3~32자입니다. 예: friend.ieum");
  return name;
}

/** 받는 사람 입력(0x 주소 또는 이름.ieum)을 주소로 바꿉니다. */
export async function resolveRecipient(input: string, ethCall: EthCall): Promise<Recipient> {
  const value = input.trim();
  if (isAddress(value)) return { address: value };
  const name = parseIeumName(value);
  if (!name) return { address: value }; // 형식 오류는 기존 validateTransfer 가 안내합니다.
  const data = names.encodeFunctionData("resolve", [name]);
  const [address] = names.decodeFunctionResult("resolve", await ethCall(NAMES_CONTRACT, data));
  if (!address || address === ZeroAddress) throw new Error(`${name}.ieum 은 등록되지 않았거나 만료되어 연결된 주소가 없습니다.`);
  return { address: getAddress(address), name: `${name}.ieum` };
}

/** 내 주소의 대표 이름. 없거나 조회에 실패하면 null. */
export async function primaryName(address: string, ethCall: EthCall): Promise<string | null> {
  try {
    const data = names.encodeFunctionData("nameOf", [getAddress(address)]);
    const [name] = names.decodeFunctionResult("nameOf", await ethCall(NAMES_CONTRACT, data));
    return typeof name === "string" && NAME_PATTERN.test(name) ? `${name}.ieum` : null;
  } catch {
    return null;
  }
}
