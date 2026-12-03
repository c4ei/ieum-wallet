import { describe, expect, it } from "vitest";
import { toUtf8String } from "ethers";
import {
  dealCalldata, describeJob, findDeal, formatBytes, pickProviders, refundableAt, storageMasterKey, storagePrice,
  type StorageMarket
} from "./backup";

const market = (providers: StorageMarket["providers"]): StorageMarket => ({
  active: true, requiredBond: "100", providers, deals: {}
});
const provider = (group: string, used = 0, bond = "100", capacity = 1) => ({
  capacity_gib: capacity, network_group: group, bond, used_bytes: used
});

describe("내 파일 백업", () => {
  it("마스터 키는 같은 개인키면 같고, 개인키와 다르다", () => {
    const key = "0x" + "11".repeat(32);
    expect(storageMasterKey(key)).toBe(storageMasterKey(key));
    expect(storageMasterKey(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(storageMasterKey(key)).not.toContain("11".repeat(32));
    expect(storageMasterKey("0x" + "12".repeat(32))).not.toBe(storageMasterKey(key));
  });

  it("가격은 체인과 같이 GiB 올림 × 일수 × 3곳", () => {
    expect(storagePrice(1, 1)).toBe((10n ** 18n / 3000n) * 3n);
    expect(storagePrice(2 ** 30 + 1, 10)).toBe((10n ** 18n / 3000n) * 3n * 2n * 10n);
  });

  it("제공자는 대역이 다르고 담보·용량이 충분한 덜 바쁜 곳 3개", () => {
    const picked = pickProviders(market({
      "0xa": provider("g1", 500),
      "0xb": provider("g1", 0),
      "0xc": provider("g2", 10),
      "0xd": provider("g3", 0, "99"),
      "0xe": provider("g4", 2 ** 30),
      "0xf": provider("g5", 20),
      "0xowner": provider("g6", 0)
    }), 100, "0xOWNER");
    expect(picked).toEqual(["0xb", "0xc", "0xf"]);
    expect(() => pickProviders(market({ "0xa": provider("g1"), "0xb": provider("g1") }), 1, "0x0")).toThrow("1곳");
  });

  it("계약 calldata와 검사", () => {
    const root = "ab".repeat(32);
    const data = dealCalldata(root, 10, 30, ["0xa", "0xb", "0xc"]);
    expect(toUtf8String(data)).toBe(`storage-deal:${root}:10:30:0xa,0xb,0xc`);
    expect(() => dealCalldata("XY", 10, 30, ["0xa", "0xb", "0xc"])).toThrow();
    expect(() => dealCalldata(root, 10, 0, ["0xa", "0xb", "0xc"])).toThrow();
  });

  it("방금 만든 계약 찾기·환불 가능 시각·표시", () => {
    const root = "cd".repeat(32);
    const deal = (start: number) => ({ owner: "0xMe", merkle_root: root, size_bytes: 1, replicas: [], start_at: start, end_at: start + 86_400, escrow: "0" });
    const found = findDeal({ ...market({}), deals: { old: deal(1), latest: deal(5), other: { ...deal(9), owner: "0xyou" } } }, "0xme", root);
    expect(found?.[0]).toBe("latest");
    expect(refundableAt(deal(0))).toBe(3 * 86_400);
    expect(formatBytes(2_600_000)).toBe("2.5 MB");
    expect(describeJob({ id: `upload:${root}`, root, chunkCount: 4, received: 0, state: "running",
      replicas: [{ address: "a", done: 4, failed: false }, { address: "b", done: 2, failed: false }, { address: "c", done: 0, failed: false }] }))
      .toBe("올리기 중 50%");
    expect(describeJob({ id: `restore:${root}`, root, chunkCount: 4, received: 1, state: "running", replicas: [] })).toBe("복원 중 25%");
  });
});
