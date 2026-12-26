import { describe, expect, it } from "vitest";
import {
  addressKey,
  clientAddress,
  normalizeAddress,
  UNKNOWN_ADDRESS,
} from "../../src/modules/realtime/realtime.client-address.js";

/** A request as clientAddress() sees it. */
const request = (remoteAddress: string | undefined, forwardedFor?: string | string[]) =>
  ({
    socket: { remoteAddress },
    headers: forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor },
  }) as unknown as Parameters<typeof clientAddress>[0];

/** The limit key of a raw address, as the gateway computes it. */
const keyOf = (raw: string) => addressKey(normalizeAddress(raw)!);

describe("normalizeAddress", () => {
  it("keeps standard IPv4 addresses", () => {
    expect(normalizeAddress("203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeAddress(" 203.0.113.7 ")).toBe("203.0.113.7");
  });

  it.each(["::ffff:203.0.113.7", "::FFFF:203.0.113.7", "::ffff:cb00:7107", "0:0:0:0:0:ffff:cb00:7107"])(
    "turns the IPv4-mapped IPv6 address %s into IPv4",
    (raw) => {
      expect(normalizeAddress(raw)).toBe("203.0.113.7");
    },
  );

  it("gives every spelling of an IPv6 address the same canonical form", () => {
    const spellings = [
      "2001:db8::1",
      "2001:DB8::1",
      "2001:db8:0:0:0:0:0:1",
      "2001:0db8:0000:0000:0000:0000:0000:0001",
      "2001:db8::0:1",
      "2001:db8:0::0:1",
      "2001:db8::1%eth0", // a zone index is ignored
    ];
    const forms = new Set(spellings.map((raw) => normalizeAddress(raw)));
    expect(forms).toEqual(new Set(["2001:db8::1"]));
  });

  it("ignores a zone index", () => {
    expect(normalizeAddress("fe80::1%eth0")).toBe(normalizeAddress("fe80::1"));
  });

  it.each([
    ["an empty string", ""],
    ["a hostname", "example.com"],
    ["a legacy hex IPv4 form", "0x7f.1"],
    ["a single-number IPv4 form", "2130706433"],
    ["an IPv4 with leading zeros", "010.0.0.1"],
    ["an out-of-range IPv4", "256.1.1.1"],
    ["an address with a port", "203.0.113.7:443"],
    ["a bracketed IPv6", "[2001:db8::1]"],
    ["two double colons", "2001::db8::1"],
    ["an over-long IPv6", "1:2:3:4:5:6:7:8:9"],
  ])("rejects %s", (_label, raw) => {
    expect(normalizeAddress(raw)).toBeNull();
  });

  it("returns null without an address", () => {
    expect(normalizeAddress(undefined)).toBeNull();
  });
});

describe("addressKey", () => {
  it("keys IPv4 per address", () => {
    expect(keyOf("203.0.113.7")).toBe("203.0.113.7");
    expect(keyOf("203.0.113.8")).not.toBe(keyOf("203.0.113.7"));
  });

  it("keys an IPv4-mapped IPv6 address like the IPv4 address", () => {
    expect(keyOf("::ffff:203.0.113.7")).toBe(keyOf("203.0.113.7"));
  });

  it("groups every address of one IPv6 /64 under one key (address rotation)", () => {
    const rotated = [
      "2001:db8:aa:bb::1",
      "2001:db8:aa:bb::2",
      "2001:db8:aa:bb:ffff:ffff:ffff:ffff",
      "2001:db8:aa:bb:1234:5678:9abc:def0",
      "2001:DB8:00AA:00BB:0:0:0:7",
    ];
    expect(new Set(rotated.map(keyOf))).toEqual(new Set(["2001:db8:aa:bb::/64"]));
  });

  it("keys neighbouring /64 prefixes separately", () => {
    expect(keyOf("2001:db8:aa:bb::1")).not.toBe(keyOf("2001:db8:aa:bc::1"));
    expect(keyOf("2001:db8:aa:bb::1")).not.toBe(keyOf("2001:db8:ab:bb::1"));
  });

  it("keeps the unknown address as its own key", () => {
    expect(addressKey(UNKNOWN_ADDRESS)).toBe(UNKNOWN_ADDRESS);
  });
});

describe("clientAddress", () => {
  it("uses the normalized socket address", () => {
    expect(clientAddress(request("::ffff:198.51.100.4"))).toBe("198.51.100.4");
    expect(clientAddress(request("2001:DB8::0:5"))).toBe("2001:db8::5");
  });

  it("uses the unknown key without a socket address", () => {
    expect(clientAddress(request(undefined))).toBe(UNKNOWN_ADDRESS);
  });

  it("ignores X-Forwarded-For when no proxy is trusted (the default)", () => {
    const forged = request("198.51.100.4", "203.0.113.99");
    expect(clientAddress(forged)).toBe("198.51.100.4");
    expect(clientAddress(forged, 0)).toBe("198.51.100.4");
  });

  it("with one trusted proxy, uses the entry that proxy appended (the rightmost)", () => {
    expect(clientAddress(request("10.0.0.2", "203.0.113.5"), 1)).toBe("203.0.113.5");
    // A client cannot choose its address by sending its own header first.
    expect(clientAddress(request("10.0.0.2", "1.1.1.1, 203.0.113.5"), 1)).toBe("203.0.113.5");
  });

  it("with two trusted proxies, uses the second entry from the right", () => {
    expect(clientAddress(request("10.0.0.3", "1.1.1.1, 203.0.113.5, 10.0.0.2"), 2)).toBe("203.0.113.5");
  });

  it("joins repeated header values and ignores surrounding whitespace", () => {
    expect(clientAddress(request("10.0.0.3", ["1.1.1.1", " 203.0.113.5 ", "10.0.0.2"]), 2)).toBe("203.0.113.5");
  });

  it("normalizes the forwarded address", () => {
    expect(clientAddress(request("10.0.0.2", "::ffff:203.0.113.5"), 1)).toBe("203.0.113.5");
    expect(clientAddress(request("10.0.0.2", "2001:DB8:0::9"), 1)).toBe("2001:db8::9");
  });

  it("uses the leftmost entry when the chain is shorter than the trusted hops", () => {
    expect(clientAddress(request("10.0.0.2", "203.0.113.5"), 3)).toBe("203.0.113.5");
  });

  it("uses the socket address without an X-Forwarded-For header", () => {
    expect(clientAddress(request("10.0.0.2"), 1)).toBe("10.0.0.2");
    expect(clientAddress(request("10.0.0.2", "  "), 1)).toBe("10.0.0.2");
  });

  it.each(["unknown", "203.0.113.5:443", "", "example.com"])(
    "falls back to the socket address when the chosen entry is %j",
    (entry) => {
      expect(clientAddress(request("10.0.0.2", `1.1.1.1, ${entry}`), 1)).toBe("10.0.0.2");
    },
  );

  it("keeps the position of empty entries, so they cannot shift which entry is trusted", () => {
    expect(clientAddress(request("10.0.0.3", "1.1.1.1, 203.0.113.5, "), 2)).toBe("203.0.113.5");
  });
});
