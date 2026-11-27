import { BlockList, isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns";
import { Agent, fetch as undiciFetch } from "undici";

// Addresses a public web page must never resolve to: loopback, private,
// link-local (cloud metadata), carrier-grade NAT, reserved and multicast
// ranges. IPv4-mapped IPv6 addresses are checked against the IPv4 rules.
const BLOCKED_ADDRESSES = new BlockList();
for (const [network, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]]) BLOCKED_ADDRESSES.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [["::", 127], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) BLOCKED_ADDRESSES.addSubnet(network, prefix, "ipv6");
export function isBlockedAddress(address) {
  const family = isIP(String(address));
  if (!family) return true;
  return BLOCKED_ADDRESSES.check(String(address), family === 6 ? "ipv6" : "ipv4");
}
// Fast check of the URL itself (scheme, local names, IP literals). Host names
// are additionally checked against their resolved addresses at connect time.
export function isPrivateOrLocalUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch { return true; }
  if (!["http:", "https:"].includes(url.protocol)) return true;
  let host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host || host === "localhost" || /\.(?:localhost|local|internal|home\.arpa)$/.test(host)) return true;
  return isIP(host) ? isBlockedAddress(host) : false;
}
// DNS lookup used for every connection: rejects names that resolve to a
// blocked address, so DNS rebinding cannot reach internal services.
export function guardedLookup(hostname, options, callback) {
  if (typeof options === "function") { callback = options; options = {}; }
  const opts = typeof options === "number" ? { family: options } : { ...options };
  dnsLookup(hostname, { ...opts, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const blocked = addresses.find(entry => isBlockedAddress(entry.address));
    if (blocked) return callback(Object.assign(new Error(`内部ネットワークのアドレス（${blocked.address}）には接続できません。`), { code: "blocked_url" }));
    if (opts.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}
const guardedAgent = new Agent({ connect: { lookup: guardedLookup } });
export function guardedFetch(url, init = {}) {
  if (isPrivateOrLocalUrl(url)) return Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("ローカル・内部ネットワークのURLには接続できません。"), { code: "blocked_url" }) }));
  return undiciFetch(url, { ...init, dispatcher: guardedAgent });
}

export function webFailure(error) {
  const status = Number(error?.upstream_status || 0), cause = String(error?.cause?.code || error?.network_code || "");
  const timeout = ["AbortError", "TimeoutError"].includes(error?.name);
  const retryable = timeout || [408, 425, 429, 500, 502, 503, 504].includes(status) || /^(ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/.test(cause);
  return { code: timeout ? "web_fetch_timeout" : status ? "web_fetch_http" : "web_fetch_network", upstream_status: status || undefined, network_code: cause || undefined, retryable,
    next_action: retryable ? "一時障害です。再試行済みなら時間を置くか別の公式ページを使ってください。" : "URL・HTTP状態・接続制限を確認してください。認証やアクセス制限を回避せず別の公開一次情報を使ってください。" };
}
export function webPageByteLimit(value = process.env.WEB_FETCH_MAX_BYTES) {
  if (value === undefined || value === "") return 20_000_000;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100_000_000) throw new Error("WEB_FETCH_MAX_BYTESは1〜100000000の整数で設定してください。");
  return limit;
}
export async function readWebPage(url, { fetchImpl = guardedFetch, validateUrl = () => {}, timeoutMs = 10000, retryDelay = () => new Promise(resolve => setTimeout(resolve, 250)), headers = {}, maxBytes = webPageByteLimit() } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 100_000_000) throw new Error("取得サイズ上限が不正です。");
  for (let attempt = 1; attempt <= 2; attempt++) {
    let current = url;
    try {
      const signal = AbortSignal.timeout(timeoutMs);
      for (let redirect = 0; redirect <= 5; redirect++) {
        validateUrl(current);
        const response = await fetchImpl(current, { method: "GET", headers, redirect: "manual", signal });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          await response.body?.cancel();
          const location = response.headers.get("location");
          if (!location || redirect === 5) throw Object.assign(new Error("リダイレクト先がないか回数上限を超えました。"), { code: "web_fetch_redirect" });
          current = new URL(location, current).href; continue;
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw Object.assign(new Error(`Web読取 HTTP ${response.status}`), { upstream_status: response.status });
        }
        if (Number(response.headers.get("content-length")) > maxBytes) {
          await response.body?.cancel();
          throw Object.assign(new Error(`取得ページが${maxBytes}バイトの上限を超えました。`), { code: "web_fetch_too_large" });
        }
        const reader = response.body.getReader(), chunks = []; let size = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read(); if (done) break;
            size += value.byteLength;
            if (size > maxBytes) throw Object.assign(new Error(`取得ページが${maxBytes}バイトの上限を超えました。`), { code: "web_fetch_too_large" });
            chunks.push(value);
          }
        } finally { await reader.cancel().catch(() => {}); }
        const body = Buffer.concat(chunks);
        return { raw: body.toString("utf8"), body, bytes: size, contentType: response.headers.get("content-type") || "", status: response.status, final_url: current, attempts: attempt };
      }
    } catch (error) {
      const blocked = [error, error?.cause].find(item => item?.code === "blocked_url");
      if (blocked) throw Object.assign(new Error(blocked.message || "ローカル・内部ネットワークのURLには接続できません。"), { code: "blocked_url", retryable: false, attempts: attempt, next_action: "公開されている別のURLを使ってください。" });
      const details = webFailure(error);
      if (!details.retryable || details.upstream_status === 429 || attempt === 2) throw Object.assign(new Error(details.code === "web_fetch_timeout" ? "URLの取得がタイムアウトしました。" : error.message || "Web読取に失敗しました。"), details, { code: error.code || details.code, attempts: attempt });
      await retryDelay();
    }
  }
}

// Response bytes are decoded by the declared or embedded charset (Shift_JIS,
// EUC-JP, ...), not assumed to be UTF-8.
export function decodeWebBody(buffer, contentType = "") {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || "");
  let label = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1];
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) label = "utf-8";
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) label = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) label = "utf-16be";
  if (!label) {
    const head = bytes.subarray(0, 4096).toString("latin1");
    label = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1] || /<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)/i.exec(head)?.[1];
  }
  try { return new TextDecoder(label || "utf-8").decode(bytes); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}
export function webContentKind(contentType = "", buffer = Buffer.alloc(0)) {
  const type = String(contentType).toLowerCase().split(";")[0].trim();
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || "");
  const head = bytes.subarray(0, 2048).toString("latin1");
  if (type === "application/pdf" || head.startsWith("%PDF-")) return "pdf";
  if (/^text\/html|application\/xhtml/.test(type) || /<html[\s>]|<!doctype html/i.test(head)) return "html";
  const binary = bytes.subarray(0, 2048).includes(0);
  if (!type || /^text\/|json|xml|javascript|csv|yaml|markdown/.test(type)) return binary ? "unsupported" : "text";
  return "unsupported";
}
export async function extractPdfText(buffer) {
  // Loaded on first use so ordinary startups do not pay for the PDF engine.
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  try {
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    return { pages: totalPages, text: text.map((page, index) => `[p.${index + 1}]\n${String(page).trim()}`).join("\n\n") };
  } finally {
    await pdf.destroy?.();
  }
}
