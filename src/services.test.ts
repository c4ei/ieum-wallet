import { describe, expect, it } from "vitest";
import { parseEther, zeroPadValue } from "ethers";
import {
  ATTEST_CONTRACT, ESCROW_CONTRACT, FILE_SCHEMA, TEAM_ARBITER, attest, availableActions, createDealTx, dealActionTx,
  dealIdFromReceipt, escrow, explainRevert, fileFingerprint, getAttestation, getDeal, shapeDeal, uidFromReceipt
} from "./services";

const B = "0x00000000000000000000000000000000000000b1", S = "0x00000000000000000000000000000000000000b2";
const raw = (state: number, deadline = 4_000_000_000n) => [B, S, TEAM_ARBITER, 1_800_000_000n, deadline, 0n, state, parseEther("2"), 0n, "중고 키보드"];

describe("이음 서비스", () => {
  it("파일 지문은 SHA-256 0x 형식", async () => {
    expect(await fileFingerprint(new Blob(["abc"]))).toBe("0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("안전거래 만들기 거래를 검증한다", () => {
    const tx = createDealTx({ seller: S, arbiter: TEAM_ARBITER, from: B, days: 7, title: "중고 키보드", amount: "1.5" });
    expect(tx.to).toBe(ESCROW_CONTRACT);
    expect(tx.value).toBe(parseEther("1.5"));
    const parsed = escrow.parseTransaction({ data: tx.data, value: tx.value })!;
    expect(parsed.name).toBe("create");
    expect(parsed.args[2]).toBe(7n * 86400n);
    expect(() => createDealTx({ seller: B, arbiter: null, from: B, days: 7, title: "x", amount: "1" })).toThrow(/내 지갑/);
    expect(() => createDealTx({ seller: S, arbiter: S, from: B, days: 7, title: "x", amount: "1" })).toThrow(/중재자/);
    expect(() => createDealTx({ seller: S, arbiter: null, from: B, days: 5, title: "x", amount: "1" })).toThrow(/기한/);
    expect(() => createDealTx({ seller: S, arbiter: null, from: B, days: 7, title: "x", amount: "0" })).toThrow(/0보다/);
    expect(() => createDealTx({ seller: S, arbiter: null, from: B, days: 7, title: "가".repeat(27), amount: "1" })).toThrow(/너무/);
    expect(() => dealActionTx("resolve", 1, { toSeller: "3", amountWei: parseEther("2") })).toThrow(/클 수 없/);
    expect(escrow.parseTransaction({ data: dealActionTx("extend", 4, { days: 14 }).data })!.args[1]).toBe(14n * 86400n);
  });

  it("역할과 상태에 맞는 버튼만 보여 준다", () => {
    const funded = shapeDeal(1, { buyer: B, seller: S, arbiter: TEAM_ARBITER, created: 1, deadline: 4_000_000_000, closed: 0, state: 1, amount: 1n, toSeller: 0n, title: "t" });
    expect(availableActions(funded, B)).toEqual(["release", "dispute"]);
    expect(availableActions(funded, S)).toEqual(["refund", "extend"]);
    expect(availableActions(funded, TEAM_ARBITER)).toEqual([]);
    const expired = { ...funded, deadline: 1, claimable: true };
    expect(availableActions(expired, B)).toEqual(["release"]);
    expect(availableActions(expired, S)).toEqual(["claim", "refund", "extend"]);
    const disputed = { ...funded, state: "disputed" as const };
    expect(availableActions(disputed, TEAM_ARBITER)).toEqual(["resolve"]);
    expect(availableActions(disputed, S)).toEqual(["refund"]);
    expect(availableActions({ ...funded, open: false, state: "released" as const }, B)).toEqual([]);
  });

  it("계약 조회: 거래·공증, 없는 번호는 null", async () => {
    const call = async (to: string, data: string) => {
      if (to === ESCROW_CONTRACT) {
        const tx = escrow.parseTransaction({ data })!;
        if (tx.args[0] !== 1n) throw new Error(`execution reverted (${escrow.encodeErrorResult("NotFound", [])})`);
        return escrow.encodeFunctionResult("get", [raw(2)]);
      }
      const tx = attest.parseTransaction({ data })!;
      if (tx.name === "issuerLabel") return attest.encodeFunctionResult("issuerLabel", ["IEUM 운영팀"]);
      return attest.encodeFunctionResult("get", [[FILE_SCHEMA, B, B, FILE_SCHEMA, 1_900_000_000n, 0n, 0n]]);
    };
    const deal = await getDeal(call, 1);
    expect(deal?.state).toBe("disputed");
    expect(deal?.title).toBe("중고 키보드");
    expect(await getDeal(call, 2)).toBeNull();
    const a = await getAttestation(call, FILE_SCHEMA);
    expect(a?.isFile).toBe(true);
    expect(a?.issuer).toBe("IEUM 운영팀");
  });

  it("영수증에서 번호를 꺼내고 오류를 사람 말로 바꾼다", () => {
    const uid = "0x" + "ab".repeat(32);
    expect(uidFromReceipt([{ address: ATTEST_CONTRACT.toLowerCase(), topics: [attest.getEvent("Attested")!.topicHash, uid] }])).toBe(uid);
    expect(dealIdFromReceipt([{ address: ESCROW_CONTRACT, topics: [escrow.getEvent("Created")!.topicHash, zeroPadValue("0x07", 32)] }])).toBe(7);
    expect(explainRevert(new Error(`execution reverted (${escrow.encodeErrorResult("TooEarly", [])})`))).toMatch(/기한 전/);
    expect(explainRevert(new Error("boom"))).toBe("boom");
  });
});
