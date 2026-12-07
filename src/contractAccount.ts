import { primaryName, type EthCall } from "./names";

export type ContractAccount = "pq" | "legacy";
export const CONTRACT_ACCOUNT_KEY = "ieum-contract-account";

export function loadContractAccount(): ContractAccount {
  try {
    return localStorage.getItem(CONTRACT_ACCOUNT_KEY) === "legacy" ? "legacy" : "pq";
  } catch {
    return "pq";
  }
}

/** 계약 안에서 내 주소(msg.sender). ieum1 계정이면 pq-evm 별칭 주소입니다. */
export function contractAccountAddress(usePq: boolean, pqEvmAlias: string, legacyAddress: string): string {
  return usePq && pqEvmAlias ? pqEvmAlias : legacyAddress;
}

/** ieum1 별칭 → 기존 0x 순서로 대표 이름을 찾습니다. */
export async function primaryNameOf(addresses: string[], ethCall: EthCall): Promise<string | null> {
  for (const address of addresses) {
    if (!address) continue;
    const name = await primaryName(address, ethCall);
    if (name) return name;
  }
  return null;
}
