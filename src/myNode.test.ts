import { describe, expect, it } from "vitest";
import { Signature, SigningKey, Wallet, sha256, toUtf8Bytes } from "ethers";
import {
  accrualExpiry,
  bondPercent,
  buildMyNodeView,
  describeReachability,
  formatDuration,
  rewardLinkState,
  rewardRegistrationMessage,
  shortId,
  signRewardLink
} from "./myNode";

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

describe("node reward link", () => {
  // 테스트 전용 무의미 키(실사용 금지)
  const wallet = new Wallet("0x" + "11".repeat(32));
  const peerId = "12D3KooWAbCdEfGhJkLmNpQrStUvWxYz123456789aBcDeFgHi";

  it("signs the validator registration message in Core account format", () => {
    const link = signRewardLink(wallet, peerId);
    expect(link.rewardAddress).toBe(wallet.address.toLowerCase());
    expect(link.rewardSignatureHex).toMatch(/^04[0-9a-f]{256}$/);
    const publicKey = "0x" + link.rewardSignatureHex.slice(0, 130);
    const r = "0x" + link.rewardSignatureHex.slice(130, 194);
    const s = "0x" + link.rewardSignatureHex.slice(194);
    const digest = sha256(toUtf8Bytes(rewardRegistrationMessage(link.rewardAddress, peerId)));
    const recovered = [27, 28].map((v) => SigningKey.recoverPublicKey(digest, Signature.from({ r, s, v })));
    expect(recovered).toContain(publicKey);
  });

  it("refuses malformed peer ids", () => {
    expect(() => signRewardLink(wallet, "../../keys")).toThrow();
    expect(() => signRewardLink(wallet, "12D3KooW0OIl" + "a".repeat(40))).toThrow();
  });

  it("classifies link state", () => {
    const base = { version: "1.0.20.0", height: 1, peers: 0, syncing: false, uptimeSeconds: 0, peerId };
    expect(rewardLinkState(base, wallet.address)).toBe("unsupported");
    expect(rewardLinkState({ ...base, rewardAddressSource: "node-wallet" }, wallet.address)).toBe("node-wallet");
    expect(rewardLinkState({ ...base, rewardAddressSource: "linked", rewardAddress: wallet.address.toLowerCase() }, wallet.address)).toBe("this-wallet");
    expect(rewardLinkState({ ...base, rewardAddressSource: "linked", rewardAddress: "0x" + "22".repeat(20) }, wallet.address)).toBe("other-wallet");
  });
});
