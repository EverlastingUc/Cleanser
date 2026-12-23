import { BlockList, isIP } from "node:net";
import dns from "node:dns";
import https from "node:https";

const restricted = new BlockList();
for (const prefix of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
]) {
  const [address, length] = prefix.split("/");
  restricted.addSubnet(address, Number(length));
}

export function selectedUrl(input) {
  if (
    typeof input !== "string" ||
    input.length > 2048 ||
    !/^https:\/\//.test(input) ||
    /[\s\\?#@]/.test(input)
  )
    throw new Error(
      "Select one exact HTTPS documentation URL without credentials, query or fragment.",
    );
  const url = new URL(input);
  if (
    url.href !== input ||
    url.port ||
    isIP(url.hostname) ||
    !/^([a-z0-9-]+\.)+[a-z]{2,63}$/.test(url.hostname) ||
    /\.(?:local|localhost|internal|home|lan|onion)$/.test(url.hostname)
  )
    throw new Error("Select a canonical HTTPS URL on a public DNS host.");
  return url;
}

// Resolve once and pin the approved public address for the connection.
export function publicLookup(host, callback, resolve = dns.lookup) {
  resolve(host, { family: 4, all: true }, (error, addresses) => {
    if (
      error ||
      !addresses?.length ||
      addresses.some(
        ({ address }) => isIP(address) !== 4 || restricted.check(address),
      )
    )
      return callback(new Error("Unapproved destination"));
    callback(null, addresses[0].address, 4);
  });
}

// Give the TLS connection the already checked address. No second lookup,
// redirects, ambient agent, cookies, credentials or response bodies.
export function checkDocumentationUrl(
  input,
  { resolve = dns.lookup, request = https.request } = {},
) {
  const url = selectedUrl(input);
  return new Promise((resolveResult) => {
    const signal = AbortSignal.timeout(5000);
    const req = request(
      url,
      {
        method: "HEAD",
        agent: false,
        signal,
        family: 4,
        maxHeaderSize: 16384,
        lookup(host, options, callback) {
          publicLookup(host, callback, resolve);
        },
      },
      (response) => {
        response.destroy();
        const code = response.statusCode;
        resolveResult(
          code >= 200 && code < 300
            ? null
            : code === 404 || code === 410
              ? "missing"
              : "unverified",
        );
      },
    );
    req.once("error", () => resolveResult("unverified"));
    req.end();
  });
}
