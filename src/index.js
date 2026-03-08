// 代理层专属鉴权头（Fetch API 读取时自动转小写）
const API_KEY_HEADER = "x-worker-auth-key";
// 动态目标头前缀，匹配 x-proxy-target-url-xxx 形式
const TARGET_PREFIX = "x-proxy-target-url-";
// 精确目标头
const TARGET_EXACT = "x-proxy-target-url";

// 不转发给上游的逐跳头（CF 注入的内部头 + 鉴权头）
const BASE_HOP_HEADERS = new Set([
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "cf-worker",
  "x-forwarded-proto",
  "x-real-ip",
  API_KEY_HEADER,
]);

// 通配 CORS 响应头，允许任意来源和自定义头
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS, PATCH, HEAD",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Max-Age": "86400",
};

export default {
  async fetch(request, env) {
    // CORS 预检直接放行
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS_HEADERS, status: 204 });
    }

    // 鉴权：校验 X-Worker-Auth-Key 与环境变量 API_KEY
    if (!env.API_KEY) {
      return json(500, { error: "Gateway Error: API_KEY is not configured in Worker." });
    }
    const apiKey = request.headers.get(API_KEY_HEADER);
    if (!apiKey || !timingSafeEqual(apiKey, env.API_KEY)) {
      return json(401, { error: "Gateway Error: Unauthorized proxy access." });
    }

    // 解析目标地址（三级降级）：带后缀头 > 精确头 > 环境变量
    let targetUrl = null;

    // 第一级：查找 x-proxy-target-url-* 前缀头，存在多个则报错
    for (const [key, value] of request.headers) {
      if (key.startsWith(TARGET_PREFIX)) {
        if (targetUrl) {
          return json(400, { error: "Gateway Error: Multiple dynamic target headers detected. Only one is allowed." });
        }
        targetUrl = value;
      }
    }

    // 第二级：精确匹配 x-proxy-target-url
    if (!targetUrl) {
      targetUrl = request.headers.get(TARGET_EXACT);
    }

    // 第三级：兜底使用环境变量 PROXY_TARGET
    if (!targetUrl) {
      targetUrl = env.PROXY_TARGET;
    }

    if (!targetUrl) {
      return json(400, { error: "Gateway Error: Missing Target URL header or PROXY_TARGET env var." });
    }

    let origin;
    try {
      origin = new URL(targetUrl);
    } catch {
      return json(400, { error: `Gateway Error: Invalid Target URL -> ${targetUrl}` });
    }

    // 拼接上游完整 URL：保留原始路径和查询参数
    const incoming = new URL(request.url);
    const basePath = origin.pathname.replace(/\/+$/, "");
    const upstreamUrl = new URL(basePath + incoming.pathname + incoming.search, origin);

    // 构建上游请求头：过滤逐跳头和目标头，覆写 Host
    const upstreamHeaders = new Headers();
    for (const [key, value] of request.headers) {
      if (!BASE_HOP_HEADERS.has(key) && !key.startsWith(TARGET_PREFIX) && key !== TARGET_EXACT) {
        upstreamHeaders.set(key, value);
      }
    }
    upstreamHeaders.set("Host", origin.host);

    // 构建请求参数，非 GET/HEAD 方法透传 body（流式半双工）
    const init = {
      method: request.method,
      headers: upstreamHeaders,
      redirect: "follow",
    };

    if (!["GET", "HEAD"].includes(request.method)) {
      init.body = request.body;
      init.duplex = "half";
    }

    // 转发请求并处理响应
    try {
      const resp = await fetch(upstreamUrl.toString(), init);

      const respHeaders = new Headers(resp.headers);
      // 清理上游响应中的 CF 内部头
      respHeaders.delete("cf-ray");
      respHeaders.delete("cf-cache-status");

      // 强制附加 CORS 头，确保前端能正常读取响应
      for (const [key, value] of Object.entries(CORS_HEADERS)) {
        respHeaders.set(key, value);
      }
      respHeaders.set("X-Worker-Proxy", "Active");

      return new Response(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers: respHeaders,
      });
    } catch (err) {
      return json(502, { error: "Bad Gateway: Upstream request failed", detail: err.message });
    }
  },
};

// 恒定时间字符串比较，防止时序攻击泄露密钥
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

// 返回带 CORS 头的 JSON 错误响应
function json(status, body) {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
}
