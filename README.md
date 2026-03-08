# Worker Proxy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/gitpetyr/worker-proxy)

部署在 Cloudflare Workers 上的轻量级反向代理。通过共享密钥鉴权，通过请求头指定上游目标，Worker 将完整转发请求与响应——包括流式 body。

## 特性

- **请求头鉴权** — 请求必须携带 `X-Worker-Auth-Key`；密钥比较采用恒定时间算法，防止时序攻击。
- **动态目标路由** — 通过请求头逐请求指定上游，支持三级降级：
  1. `X-Proxy-Target-Url-<后缀>` （动态前缀头）
  2. `X-Proxy-Target-Url` （精确头）
  3. `PROXY_TARGET` 环境变量
- **流式 Body 透传** — 非 GET/HEAD 请求的 body 以半双工流式直接转发。
- **逐跳头剥离** — Cloudflare 内部注入的头和鉴权头在到达上游前被移除。
- **通配 CORS** — 每个响应都附加宽松的 CORS 头，浏览器客户端可直接调用 API。

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 配置密钥

```bash
npx wrangler secret put API_KEY
# 按提示输入一个强随机密钥
```

可选：在 `wrangler.toml` 中设置默认上游地址：

```toml
[vars]
PROXY_TARGET = "https://your-upstream.example.com"
```

### 3. 部署

```bash
npm run deploy
```

### 4. 发送请求

```bash
curl https://<worker-name>.<account>.workers.dev/any/path \
  -H "X-Worker-Auth-Key: <your-api-key>" \
  -H "X-Proxy-Target-Url: https://httpbin.org"
```

## 请求头说明

| 头名称 | 必需 | 说明 |
|---|---|---|
| `X-Worker-Auth-Key` | **是** | 必须与 Worker 中配置的 `API_KEY` 密钥一致。 |
| `X-Proxy-Target-Url` | 否 | 精确上游地址（如 `https://api.example.com`）。 |
| `X-Proxy-Target-Url-<后缀>` | 否 | 同上，后缀可任意命名——适用于避免头合并冲突的场景。每次请求只允许**一个**此类头。 |

若未传递任何目标头，Worker 将降级使用 `PROXY_TARGET` 环境变量。若均未设置，返回 `400`。

## 环境变量

| 名称 | 类型 | 说明 |
|---|---|---|
| `API_KEY` | Secret | 共享鉴权密钥（通过 `wrangler secret put` 设置）。 |
| `PROXY_TARGET` | Variable | 可选的默认上游 URL（在 `wrangler.toml` 的 `[vars]` 中设置）。 |

## 工作原理

```
客户端                        Worker Proxy                       上游
  │                               │                               │
  │  请求 + 鉴权头                │                               │
  │  + 目标头                     │                               │
  │──────────────────────────────►│                               │
  │                               │  剥离逐跳/鉴权/目标头        │
  │                               │  重写 Host                    │
  │                               │  转发 method + body           │
  │                               │──────────────────────────────►│
  │                               │                               │
  │                               │◄──────────────────────────────│
  │                               │  清理 CF 内部头               │
  │                               │  附加 CORS + 代理标记         │
  │◄──────────────────────────────│                               │
```

1. **CORS 预检** — `OPTIONS` 请求直接返回 `204`。
2. **鉴权校验** — 使用恒定时间算法比较 `X-Worker-Auth-Key` 与 `API_KEY`。
3. **目标解析** — 三级降级策略确定上游地址。
4. **URL 拼接** — 上游 origin 的基础路径与请求的 path 和 query string 合并。
5. **头过滤** — 剥离 Cloudflare 注入头、鉴权头和所有目标头；重写 `Host`。
6. **转发** — 请求发往上游。带 body 的请求以 `request.body` 流式直传。
7. **响应** — 上游响应附加 CORS 头和 `X-Worker-Proxy: Active` 标记后返回客户端。

## 错误响应

所有错误以 JSON 格式返回，均附带 CORS 头。

| 状态码 | 含义 |
|---|---|
| `400` | 目标 URL 缺失/无效，或存在多个动态目标头。 |
| `401` | `X-Worker-Auth-Key` 缺失或不正确。 |
| `500` | Worker 环境中未配置 `API_KEY`。 |
| `502` | 上游请求失败（网络错误、DNS 解析失败等）。 |

## 本地开发

```bash
# 启动本地开发服务器
npm run dev
```

Wrangler 会提示创建 `.dev.vars` 文件来配置密钥：

```env
API_KEY=test-key
```

## 许可证

[MIT](LICENSE)
