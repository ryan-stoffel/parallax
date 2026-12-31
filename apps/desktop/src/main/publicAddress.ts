import { BlockList, connect, isIPv4, isIPv6, type Socket } from "node:net";
import { networkInterfaces } from "node:os";

// Connections to public addresses alone, for the pages of another computer's localhost sites (0117):
// what's here, on this computer or its networks, isn't theirs to reach. The rules are those of the
// agents' browser (daemon/src/public_proxy.rs), and its tests' addresses are tested here too.

/** The addresses a name has now. */
export type Resolve = (name: string) => Promise<string[]>;

/** Adds a range to `list`. An IPv4 one goes in the IPv6 forms that a translator turns back into it too. */
function add(list: BlockList, address: string, prefix: number): void {
  if (!isIPv4(address)) return list.addSubnet(address, prefix, "ipv6");
  list.addSubnet(address, prefix, "ipv4");
  // NAT64, then 6to4.
  list.addSubnet(`64:ff9b::${address}`, 96 + prefix, "ipv6");
  const [a, b, c, d] = address.split(".").map((part) => Number(part).toString(16).padStart(2, "0"));
  list.addSubnet(`2002:${a}${b}:${c}${d}::`, 16 + prefix, "ipv6");
}

/** This computer and the local networks, as `local_v4` and `local_v6` there list them. */
const local = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
  ["::", 96],
  ["64:ff9b:1::", 48],
  ["2001::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  add(local, address, prefix);

/** Whether `address` is on the internet, and none that this computer's `own` interfaces hold. */
export function isPublic(address: string, own = Object.values(networkInterfaces()).flat()) {
  const family = isIPv4(address) ? "ipv4" : "ipv6";
  // One with a zone, such as `fe80::1%en0`, is link-local.
  if (family === "ipv6" && (!isIPv6(address) || address.includes("%"))) return false;
  const mine = new BlockList();
  for (const held of own)
    if (held) add(mine, held.address.split("%")[0]!, held.family === "IPv4" ? 32 : 128);
  return !local.check(address, family) && !mine.check(address, family);
}

/**
 * Connects to `port` of `hostname`, a URL's, when every address it has is public. It connects only to
 * the addresses it checked, so a name that resolves elsewhere a second time changes nothing.
 */
export async function connectPublic(
  resolve: Resolve,
  hostname: string,
  port: number,
): Promise<Socket> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const found = isIPv4(host) || isIPv6(host) ? [host] : await resolve(host);
  if (!found.length || !found.every((address) => isPublic(address)))
    throw new Error(`${host} has no public address`);
  const addresses = found.map((address) => ({ address, family: isIPv4(address) ? 4 : 6 }));
  return new Promise((done, fail) => {
    const socket = connect({
      host,
      port,
      noDelay: true,
      autoSelectFamily: true,
      lookup: (_name, _options, answer) => answer(null, addresses),
    });
    socket.once("error", fail).once("connect", () => {
      socket.off("error", fail);
      done(socket);
    });
  });
}
