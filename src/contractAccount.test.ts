import { describe, expect, it } from "vitest";
import { Interface } from "ethers";
import { contractAccountAddress, primaryNameOf } from "./contractAccount";

const names = new Interface(["function nameOf(address account) view returns (string)"]);
const PQ = "0x1111111111111111111111111111111111111111";
const LEGACY = "0x2222222222222222222222222222222222222222";

describe("contract account", () => {
  it("uses the pq-evm alias only when pq contracts are active", () => {
    expect(contractAccountAddress(true, PQ, LEGACY)).toBe(PQ);
    expect(contractAccountAddress(false, PQ, LEGACY)).toBe(LEGACY);
    expect(contractAccountAddress(true, "", LEGACY)).toBe(LEGACY);
  });

  it("prefers the ieum1 alias name and falls back to the 0x name", async () => {
    const book: Record<string, string> = { [LEGACY.toLowerCase()]: "old-name" };
    const call = async (_to: string, data: string) => {
      const [account] = names.decodeFunctionData("nameOf", data);
      return names.encodeFunctionResult("nameOf", [book[String(account).toLowerCase()] ?? ""]);
    };
    expect(await primaryNameOf([PQ, LEGACY], call)).toBe("old-name.ieum");
    book[PQ.toLowerCase()] = "new-name";
    expect(await primaryNameOf([PQ, LEGACY], call)).toBe("new-name.ieum");
  });
});
