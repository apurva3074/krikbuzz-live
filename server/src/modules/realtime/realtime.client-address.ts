/**
 * Client addresses for WebSocket connection limits (docs/realtime.md).
 *
 * - normalizeAddress(): one canonical text form per address, so equivalent
 *   spellings ("2001:DB8:0:0::1", "2001:db8::1") count as the same client, and
 *   IPv4-mapped IPv6 ("::ffff:1.2.3.4") counts as the IPv4 address.
 * - addressKey(): the key limits are counted under. IPv6 is grouped by /64,
 *   the smallest block one subscriber normally controls, so rotating through
 *   addresses in it does not bypass a per-IP limit. IPv4 is per address.
 * - clientAddress(): the address of the client, from the socket, or from
 *   X-Forwarded-For only when a trusted proxy hop count is configured.
 *
 * Parsing: node:net isIP() decides whether text is an IP address at all (it
 * accepts only standard dotted-quad IPv4 and standard IPv6 text); ipaddr.js
 * (the parser Express uses for its own proxy handling) then gives the 16-bit
 * groups. Nothing here parses IPv6 text by hand.
 */
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

/** Key used when the socket has no usable address (e.g. it already closed). */
export const UNKNOWN_ADDRESS = "unknown";
export const MAX_TRUSTED_PROXY_HOPS = 10;

/** The canonical form of an IP address, or null when `raw` is not one. */
export function normalizeAddress(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const value = raw.trim();
  // A zone index ("fe80::1%eth0") names a local interface, not a different host.
  const zone = value.indexOf("%");
  const bare = zone === -1 ? value : value.slice(0, zone);
  // isIP() first: ipaddr.js alone also accepts legacy IPv4 forms ("0x7f.1").
  const family = isIP(bare);
  if (family === 4) return ipaddr.IPv4.parse(bare).toString();
  if (family !== 6) return null;
  const address = ipaddr.IPv6.parse(bare);
  return address.isIPv4MappedAddress() ? address.toIPv4Address().toString() : address.toString();
}

/** The limit key of a normalized address: IPv4 as is, IPv6 as its /64 prefix. */
export function addressKey(address: string): string {
  if (isIP(address) !== 6) return address;
  const groups = ipaddr.IPv6.parse(address).parts.slice(0, 4);
  return `${groups.map((group) => group.toString(16)).join(":")}::/64`;
}

/**
 * The client's normalized address.
 *
 * trustedProxyHops = 0 (the default): the socket's peer address;
 * X-Forwarded-For is ignored, because any client can send it.
 *
 * trustedProxyHops = H: the chain is [...X-Forwarded-For entries, peer], the
 * nearest hop last. Each trusted proxy appends the address it received the
 * request from, so the client is the entry H places from the right; entries
 * further left were written by the client and are never used. A chain that is
 * too short (the request did not pass through every proxy) yields its leftmost
 * entry; an entry that is not an IP address yields the peer address.
 */
export function clientAddress(request: Pick<IncomingMessage, "headers" | "socket">, trustedProxyHops = 0): string {
  const peer = normalizeAddress(request.socket.remoteAddress) ?? UNKNOWN_ADDRESS;
  if (trustedProxyHops <= 0) return peer;
  const header = request.headers["x-forwarded-for"];
  const raw = Array.isArray(header) ? header.join(",") : (header ?? "");
  // Empty entries keep their position: dropping them would shift which entry is trusted.
  const entries = raw.trim() === "" ? [] : raw.split(",");
  if (entries.length === 0) return peer;
  const index = Math.max(0, entries.length - trustedProxyHops); // chain[len - 1 - H], chain = [...entries, peer]
  return normalizeAddress(entries[index]) ?? peer;
}
