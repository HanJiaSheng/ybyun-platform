import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 1_048_576;
const MAX_RESPONSE_BYTES = 5_242_880;
const DEFAULT_MAX_REDIRECTS = 5;
const MAX_REDIRECTS = 10;

function boundedInteger(value, fallback, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(Math.floor(number), maximum);
}

function ipv4Number(address) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return octets.reduce((value, octet) => ((value << 8) | octet) >>> 0, 0);
}

function ipv4InCidr(value, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (value & mask) === (base & mask);
}

function isBlockedIpv4(address) {
  const value = ipv4Number(address);
  if (value === null) return true;
  const ranges = [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10], // shared space; includes Alibaba metadata 100.100.100.200
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ];
  return ranges.some(([base, bits]) => ipv4InCidr(value, ipv4Number(base), bits));
}

function ipv6Number(address) {
  let input = address.toLowerCase().split("%")[0];
  if (input.includes(".")) {
    const lastColon = input.lastIndexOf(":");
    const ipv4 = ipv4Number(input.slice(lastColon + 1));
    if (ipv4 === null) return null;
    input = `${input.slice(0, lastColon)}:${(ipv4 >>> 16).toString(16)}:${(ipv4 & 0xffff).toString(16)}`;
  }
  const doubleColon = input.indexOf("::");
  if (doubleColon !== -1 && doubleColon !== input.lastIndexOf("::")) return null;
  const left = (doubleColon === -1 ? input : input.slice(0, doubleColon)).split(":").filter(Boolean);
  const right = (doubleColon === -1 ? "" : input.slice(doubleColon + 2)).split(":").filter(Boolean);
  const missing = 8 - left.length - right.length;
  if ((doubleColon === -1 && missing !== 0) || (doubleColon !== -1 && missing < 1)) return null;
  const parts = [...left, ...Array(missing).fill("0"), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.reduce((value, part) => (value << 16n) | BigInt(`0x${part}`), 0n);
}

function ipv6InCidr(value, base, bits) {
  if (bits === 0) return true;
  const shift = 128n - BigInt(bits);
  return (value >> shift) === (base >> shift);
}

function isBlockedIpv6(address) {
  const value = ipv6Number(address);
  if (value === null) return true;
  const ranges = [
    ["::", 96],
    ["::ffff:0:0", 96],
    ["64:ff9b::", 96],
    ["64:ff9b:1::", 48],
    ["100::", 64],
    ["2001::", 23],
    ["2001:2::", 48],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["3fff::", 20],
    ["fc00::", 7],
    ["fe80::", 9],
    ["ff00::", 8],
  ];
  return ranges.some(([base, bits]) => ipv6InCidr(value, ipv6Number(base), bits));
}

function normalizedHostname(hostname) {
  const value = String(hostname || "").toLowerCase();
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
}

function isKnownLocalHostname(hostname) {
  return hostname === "localhost"
    || hostname.endsWith(".localhost")
    || hostname === "metadata.google.internal"
    || hostname === "metadata.google.com"
    || hostname === "instance-data.ec2.internal";
}

function assertPublicAddress(address) {
  const normalized = normalizedHostname(address);
  const family = isIP(normalized);
  if ((family === 4 && isBlockedIpv4(normalized)) || (family === 6 && isBlockedIpv6(normalized))) {
    throw new Error("web_fetch blocked a private or non-public network target");
  }
  if (!family) throw new Error("web_fetch DNS returned an invalid address");
}

async function resolveSafeTarget(url, { resolveDns, lookupImpl }) {
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("web_fetch only supports http and https URLs");
  }
  if (url.username || url.password) {
    throw new Error("web_fetch does not allow credentials in URLs");
  }
  const hostname = normalizedHostname(url.hostname);
  if (!hostname || isKnownLocalHostname(hostname)) {
    throw new Error("web_fetch blocked a local network target");
  }
  const family = isIP(hostname);
  if (family) {
    assertPublicAddress(hostname);
    return [{ address: hostname, family }];
  }
  if (!resolveDns) return [];
  let records;
  try {
    records = await lookupImpl(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error("web_fetch could not resolve the target hostname");
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("web_fetch could not resolve the target hostname");
  }
  for (const record of records) assertPublicAddress(record?.address);
  return records.map((record) => ({
    address: normalizedHostname(record.address),
    family: Number(record.family) || isIP(normalizedHostname(record.address)),
  }));
}

function responseStatus(response) {
  return Number(response?.status ?? response?.statusCode ?? 0);
}

function responseHeader(response, name) {
  const fromFetch = response?.headers?.get?.(name);
  if (fromFetch !== undefined && fromFetch !== null) return fromFetch;
  const value = response?.headers?.[String(name).toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

async function releaseResponse(response) {
  if (response?.body?.cancel) {
    await response.body.cancel().catch(() => {});
    return;
  }
  if (typeof response?.destroy === "function") {
    response.destroy();
    return;
  }
  response?.resume?.();
}

function createPinnedLookup(records) {
  return (_hostname, options, callback) => {
    let lookupOptions = options;
    let done = callback;
    if (typeof options === "function") {
      done = options;
      lookupOptions = {};
    }
    const requestedFamily = Number(lookupOptions?.family) || 0;
    const candidates = requestedFamily
      ? records.filter((record) => record.family === requestedFamily)
      : records;
    if (candidates.length === 0) {
      const error = new Error("web_fetch has no validated address for the requested family");
      error.code = "ENOTFOUND";
      done(error);
      return;
    }
    if (lookupOptions?.all) {
      done(null, candidates.map((record) => ({ ...record })));
      return;
    }
    done(null, candidates[0].address, candidates[0].family);
  };
}

function requestWithPinnedDns(url, records, { signal, requestImpl }) {
  const transport = requestImpl || (url.protocol === "https:" ? httpsRequest : httpRequest);
  const hostname = normalizedHostname(url.hostname);
  const requestOptions = {
    method: "GET",
    signal,
    lookup: createPinnedLookup(records),
    autoSelectFamily: false,
    headers: {
      Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
      Host: url.host,
    },
    ...((url.protocol === "https:" && !isIP(hostname)) ? { servername: hostname } : {}),
  };
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = transport(url, requestOptions, resolve);
    } catch (error) {
      reject(error);
      return;
    }
    request.once?.("error", reject);
    request.end();
  });
}

async function readTextWithLimit(response, maxBytes) {
  const contentLength = Number(responseHeader(response, "content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await releaseResponse(response);
    throw new Error(`web_fetch response exceeds ${maxBytes} bytes`);
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`web_fetch response exceeds ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(bytes);
  }
  if (typeof response?.[Symbol.asyncIterator] === "function") {
    const chunks = [];
    let total = 0;
    for await (const rawChunk of response) {
      const chunk = typeof rawChunk === "string" ? new TextEncoder().encode(rawChunk) : rawChunk;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await releaseResponse(response);
        throw new Error(`web_fetch response exceeds ${maxBytes} bytes`);
      }
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(bytes);
  }
  if (typeof response?.text !== "function") throw new Error("web_fetch received an unreadable response body");
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error(`web_fetch response exceeds ${maxBytes} bytes`);
  return text;
}

export async function safeFetchText(input, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const lookupImpl = options.lookupImpl || dnsLookup;
  const usePinnedTransport = Boolean(options.requestImpl)
    || !options.fetchImpl
    || options.fetchImpl === globalThis.fetch;
  const resolveDns = usePinnedTransport || Boolean(options.lookupImpl);
  const timeoutMs = boundedInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const maxBytes = boundedInteger(options.maxBytes, DEFAULT_MAX_BYTES, MAX_RESPONSE_BYTES);
  const maxRedirects = boundedInteger(options.maxRedirects, DEFAULT_MAX_REDIRECTS, MAX_REDIRECTS);
  const signal = AbortSignal.timeout(timeoutMs);
  let current;
  try {
    current = new URL(input);
  } catch {
    throw new Error("web_fetch received an invalid URL");
  }

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const records = await resolveSafeTarget(current, { resolveDns, lookupImpl });
    let response;
    try {
      response = usePinnedTransport
        ? await requestWithPinnedDns(current, records, { signal, requestImpl: options.requestImpl })
        : await fetchImpl(current, { method: "GET", redirect: "manual", signal });
    } catch (error) {
      if (signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") {
        throw new Error(`web_fetch timed out after ${timeoutMs}ms`);
      }
      throw error;
    }

    const status = responseStatus(response);
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = responseHeader(response, "location");
      await releaseResponse(response);
      if (hop >= maxRedirects) throw new Error("web_fetch exceeded the redirect limit");
      if (!location) throw new Error("web_fetch redirect is missing a Location header");
      current = new URL(location, current);
      continue;
    }
    if (status < 200 || status >= 300) {
      await releaseResponse(response);
      throw new Error(`web_fetch returned HTTP ${status}`);
    }
    try {
      const text = await readTextWithLimit(response, maxBytes);
      return { url: current.toString(), text, response };
    } catch (error) {
      if (signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") {
        throw new Error(`web_fetch timed out after ${timeoutMs}ms`);
      }
      throw error;
    }
  }
  throw new Error("web_fetch exceeded the redirect limit");
}
