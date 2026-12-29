import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";

/*
 * Calling addresses a business typed in (web pages to learn from, their own API, an MCP server)
 * without letting them reach the server's own network: only public addresses, checked again when the
 * connection is made so a name that changes its answer (DNS rebinding) can't get round the check.
 */

/** Loopback, private, link-local, carrier-NAT, cloud-metadata and reserved ranges, v4 and v6. */
let blocked: BlockList | null = null;
function blockList(): BlockList {
  if (blocked) return blocked;
  const bl = new BlockList();
  bl.addSubnet("0.0.0.0", 8, "ipv4");
  bl.addSubnet("10.0.0.0", 8, "ipv4");
  bl.addSubnet("100.64.0.0", 10, "ipv4"); // carrier-grade NAT
  bl.addSubnet("127.0.0.0", 8, "ipv4");
  bl.addSubnet("169.254.0.0", 16, "ipv4"); // link-local, incl. 169.254.169.254 cloud metadata
  bl.addSubnet("172.16.0.0", 12, "ipv4");
  bl.addSubnet("192.0.0.0", 24, "ipv4");
  bl.addSubnet("192.168.0.0", 16, "ipv4");
  bl.addSubnet("198.18.0.0", 15, "ipv4"); // benchmarking
  bl.addSubnet("224.0.0.0", 4, "ipv4"); // multicast
  bl.addSubnet("240.0.0.0", 4, "ipv4"); // reserved + 255.255.255.255
  bl.addAddress("::", "ipv6");
  bl.addAddress("::1", "ipv6");
  bl.addSubnet("fc00::", 7, "ipv6"); // unique local (fc00–fdff)
  bl.addSubnet("fe80::", 10, "ipv6"); // link-local
  bl.addSubnet("fec0::", 10, "ipv6"); // site-local (deprecated)
  bl.addSubnet("ff00::", 8, "ipv6"); // multicast
  bl.addSubnet("64:ff9b::", 96, "ipv6"); // NAT64, can map to any v4
  blocked = bl;
  return bl;
}

/** An IPv4 address embedded in a v6 one (::ffff:127.0.0.1 or its hex form ::ffff:7f00:1), else null. */
function embeddedV4(ip: string): string | null {
  const low = ip.toLowerCase();
  const dotted = /^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(low);
  if (dotted) return dotted[1] as string;
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(low);
  if (hex) {
    const a = Number.parseInt(hex[1] as string, 16);
    const b = Number.parseInt(hex[2] as string, 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return null;
}

/**
 * True for any address that isn't on the public internet. IPv6 is parsed properly, and v4-mapped v6
 * (both ::ffff:127.0.0.1 and the hex ::ffff:7f00:1) is unwrapped and checked as v4, so neither form
 * can be used to reach loopback or cloud metadata. Anything that isn't a valid IP is treated as unsafe.
 */
export function isPrivateAddress(ip: string): boolean {
  const type = isIP(ip);
  if (type === 0) return true;
  if (type === 6) {
    const v4 = embeddedV4(ip);
    if (v4 && isIP(v4) === 4) return blockList().check(v4, "ipv4");
  }
  return blockList().check(ip, type === 4 ? "ipv4" : "ipv6");
}

export type NetOptions = {
  /** Local test servers only (AGENT_TOOLS_ALLOW_PRIVATE=1 in development and tests). */
  allowPrivate?: boolean;
};

const notPublic = "That address isn't on the public internet.";

/** Throws unless the address is http(s), has no password in it, and points at the public internet. */
export async function assertPublicUrl(raw: string, opts: NetOptions = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("That isn't a web address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("Only web addresses (http or https) can be used.");
  if (url.username || url.password) throw new Error("Addresses with a username or password can't be used.");
  if (opts.allowPrivate) return url;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw new Error(notPublic);
  return url;
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/** dns.lookup for sockets that refuses private answers. */
function publicLookup(hostname: string, options: { all?: boolean }, callback: LookupCallback) {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "");
    if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address)))
      return callback(Object.assign(new Error(notPublic), { code: "ENOTPUBLIC" }), "");
    if (options.all) return callback(null, addresses);
    const first = addresses[0] as LookupAddress;
    return callback(null, first.address, first.family);
  });
}

/**
 * Opens connections to public addresses only. A name is checked when it's looked up; a plain IP address
 * is never looked up, so it's checked here, which also covers one that a redirect leads to.
 */
export function publicConnector(): buildConnector.connector {
  const connect = buildConnector({ lookup: publicLookup as never });
  return (options, callback) => {
    const host = options.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && isPrivateAddress(host))
      return callback(Object.assign(new Error(notPublic), { code: "ENOTPUBLIC" }), null);
    return connect(options, callback);
  };
}

let guarded: Agent | null = null;

/** fetch that only connects to public addresses: every connection, redirects included. */
export function publicFetch(opts: NetOptions = {}): typeof fetch {
  if (opts.allowPrivate) return fetch;
  guarded ??= new Agent({ connect: publicConnector() });
  const dispatcher = guarded;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const target = input instanceof Request ? input.url : String(input);
    const host = new URL(target).hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && isPrivateAddress(host)) throw new Error(notPublic);
    try {
      return await undiciFetch(input as never, { ...(init as object), dispatcher } as never);
    } catch (err) {
      // undici wraps connection errors as "fetch failed"; say why when it was this guard.
      if ((err as { cause?: { code?: string } }).cause?.code === "ENOTPUBLIC") throw new Error(notPublic);
      throw err;
    }
  }) as unknown as typeof fetch;
}

/** Reads a response body as text, refusing more than `maxBytes`. */
export async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("The answer was too big.");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
