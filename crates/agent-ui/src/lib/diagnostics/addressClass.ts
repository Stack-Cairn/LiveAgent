/**
 * Classifies a provider endpoint by its host name literal.
 *
 * No DNS lookup: a name such as `api.example.com` reads as public even when
 * it resolves to a LAN address. The class matters because a managed K-brain
 * only bypasses the app proxy for loopback hosts, so a LAN endpoint with
 * "use system proxy" on is sent to the proxy.
 */
import type { ProviderProbeAddressClass } from "./probeResults";

export type AddressClass = ProviderProbeAddressClass;

function hostOf(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // `192.168.1.5:8080/v1` has no scheme; `localhost:8080` would parse as one.
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    return new URL(candidate).hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
  } catch {
    return "";
  }
}

function ipv4Octets(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  return octets.every((octet) => octet <= 255) ? octets : null;
}

function classifyIpv4(octets: readonly number[]): AddressClass {
  const [a = 0, b = 0] = octets;
  if (a === 127) return "loopback";
  if (a === 10) return "private";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 169 && b === 254) return "private";
  // 0.0.0.0 is a bind address, not a destination.
  if (a === 0) return "unknown";
  return "public";
}

function classifyIpv6(host: string): AddressClass {
  // Drop a zone id (`fe80::1%eth0`, percent-encoded by the URL parser).
  const address = host.replace(/%.*$/, "");
  if (address === "::1") return "loopback";
  if (address === "::") return "unknown";
  // IPv4-mapped: `::ffff:192.168.1.5`, normalised by the URL parser to `::ffff:c0a8:105`.
  const mapped = /^::ffff:(?:(\d{1,3}(?:\.\d{1,3}){3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(
    address,
  );
  if (mapped) {
    if (mapped[1]) {
      const octets = ipv4Octets(mapped[1]);
      return octets ? classifyIpv4(octets) : "unknown";
    }
    const high = Number.parseInt(mapped[2] ?? "0", 16);
    const low = Number.parseInt(mapped[3] ?? "0", 16);
    return classifyIpv4([high >> 8, high & 0xff, low >> 8, low & 0xff]);
  }
  const first = Number.parseInt(address.split(":")[0] || "0", 16);
  if (Number.isNaN(first)) return "unknown";
  // fe80::/10 link-local, fc00::/7 unique local.
  if ((first & 0xffc0) === 0xfe80) return "private";
  if ((first & 0xfe00) === 0xfc00) return "private";
  return "public";
}

/** `loopback`, `private` (RFC1918, link-local, ULA, `.local`, `.lan`), `public` or `unknown`. */
export function classifyEndpointAddress(endpoint: string): AddressClass {
  const host = hostOf(endpoint);
  if (!host) return "unknown";
  if (host === "localhost" || host.endsWith(".localhost")) return "loopback";
  const octets = ipv4Octets(host);
  if (octets) return classifyIpv4(octets);
  if (host.includes(":")) return classifyIpv6(host);
  if (host.endsWith(".local") || host.endsWith(".lan")) return "private";
  // A single-label name (`nas`) cannot be placed without resolving it.
  if (!host.includes(".")) return "unknown";
  return "public";
}
