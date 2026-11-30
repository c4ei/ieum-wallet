import { describe, expect, it } from "vitest";
import { Interface } from "ethers";
import { NAMES_CONTRACT, parseIeumName, primaryName, resolveRecipient } from "./names";

const abi = new Interface([
  "function resolve(string name) view returns (address)",
  "function nameOf(address account) view returns (string)"
]);
const FRIEND = "0x00000000000000000000000000000000000000AA";

function fakeChain(table: Record<string, string>, reverse: Record<string, string> = {}) {
  const calls: string[] = [];
  const ethCall = async (to: string, data: string) => {
    calls.push(to);
    const parsed = abi.parseTransaction({ data })!;
    if (parsed.name === "resolve") return abi.encodeFunctionResult("resolve", [table[parsed.args[0]] ?? "0x0000000000000000000000000000000000000000"]);
    return abi.encodeFunctionResult("nameOf", [reverse[String(parsed.args[0]).toLowerCase()] ?? ""]);
  };
  return { ethCall, calls };
}

describe(".ieum 이름", () => {
  it("이름.ieum 만 이름으로 본다", () => {
    expect(parseIeumName("Friend.IEUM")).toBe("friend");
    expect(parseIeumName("friend")).toBeNull();
    expect(parseIeumName("0x00000000000000000000000000000000000000aa")).toBeNull();
    expect(() => parseIeumName("ab.ieum")).toThrow("3~32자");
  });

  it("이름을 체인 계약으로 주소로 바꾼다", async () => {
    const chain = fakeChain({ friend: FRIEND });
    await expect(resolveRecipient(" friend.ieum ", chain.ethCall)).resolves.toEqual({
      address: FRIEND, name: "friend.ieum"
    });
    expect(chain.calls).toEqual([NAMES_CONTRACT]);
  });

  it("주소 입력은 조회하지 않고, 없는 이름은 막는다", async () => {
    const chain = fakeChain({});
    await expect(resolveRecipient(FRIEND, chain.ethCall)).resolves.toEqual({ address: FRIEND });
    expect(chain.calls).toEqual([]);
    await expect(resolveRecipient("nobody.ieum", chain.ethCall)).rejects.toThrow("연결된 주소가 없습니다");
  });

  it("대표 이름은 없거나 실패하면 null", async () => {
    const chain = fakeChain({}, { [FRIEND.toLowerCase()]: "friend" });
    await expect(primaryName(FRIEND, chain.ethCall)).resolves.toBe("friend.ieum");
    await expect(primaryName("0x00000000000000000000000000000000000000bb", chain.ethCall)).resolves.toBeNull();
    await expect(primaryName(FRIEND, async () => { throw new Error("rpc down"); })).resolves.toBeNull();
  });
});
