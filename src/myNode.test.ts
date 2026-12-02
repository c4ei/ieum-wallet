import { describe, expect, it } from "vitest";
import { accrualExpiry, bondPercent, buildMyNodeView, describeReachability, formatDuration, shortId } from "./myNode";

const ONE = 10n ** 18n;

describe("my node card", () => {
  it("guides private nodes to open the UDP port", () => {
    expect(describeReachability("public").guidance).toBeNull();
    expect(describeReachability("private").guidance).toContain("UDP 7001");
    expect(describeReachability(undefined).reachabilityLabel).toBe("알 수 없음");
  });

  it("caps bond progress at 100 percent", () => {
    expect(bondPercent(25n * ONE, 100n * ONE)).toBe(25);
    expect(bondPercent(150n * ONE, 100n * ONE)).toBe(100);
    expect(bondPercent(0n, 0n)).toBe(100);
  });

  it("formats accrual amounts in IEUM", () => {
    const view = buildMyNodeView(
      { version: "1.0.19.0", height: 10, peers: 4, syncing: false, uptimeSeconds: 60, reachability: "public", rewardAddress: "0x0000000000000000000000000000000000000001" },
      { active: true, locked: (3n * ONE / 10n).toString(), bond: (3n * ONE / 10n).toString(), bondRequired: (100n * ONE).toString(), remaining: "0", bonded: false, dailyCap: (3n * ONE / 10n).toString(), minimumDaysToBond: 333, todayUsed: "0" }
    );
    expect(view.locked).toBe("0.3");
    expect(view.bondRequired).toBe("100.0");
    expect(view.bondPercent).toBe(0.3);
    expect(view.daysToBond).toBe(333);
  });

  it("works without a reward address", () => {
    const view = buildMyNodeView({ version: "1.0.18.0", height: 1, peers: 0, syncing: true, uptimeSeconds: 1 }, null);
    expect(view.bondPercent).toBe(0);
    expect(view.locked).toBe("0.0");
  });
});

describe("my node extras", () => {
  it("warns when accrual expires within a week", () => {
    const day = 24 * 60 * 60 * 1000;
    const now = 100 * day;
    expect(accrualExpiry(103, now).expiryWarning).toBe(true);
    expect(accrualExpiry(130, now).expiryWarning).toBe(false);
    expect(accrualExpiry(103, now).expiresAt?.getTime()).toBe(104 * day);
    expect(accrualExpiry(null, now).expiresAt).toBeNull();
  });

  it("formats uptime and peer ids", () => {
    expect(formatDuration(90061)).toBe("1일 1시간");
    expect(formatDuration(3720)).toBe("1시간 2분");
    expect(formatDuration(59)).toBe("0분");
    expect(shortId("12D3KooWabcdefghijklmnop")).toBe("12D3Ko…klmnop");
  });
});
