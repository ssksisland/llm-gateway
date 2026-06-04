import http from "node:http";
import https from "node:https";
import { mkdir, readFile, appendFile } from "node:fs/promises";
import { dirname, extname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const configPath = join(projectRoot, "config.json");
const requestLogPath = join(projectRoot, "requests.log");
const responseLogPath = join(projectRoot, "responses.log");
const publicRoot = join(projectRoot, "public");
let nextRequestId = 1;

// 这些 header 只对当前连接有效，代理转发时需要移除，避免影响供应商连接。
const hopByHopHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host"
]);

const staticMimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"]
]);

function timestamp() {
  return new Date().toISOString();
}

// 给每次代理请求一个本地递增 id，方便把 requests.log 和 responses.log 精确对上。
function createRequestId() {
  const id = nextRequestId;
  nextRequestId += 1;
  return id;
}

// 允许配置里只写 127.0.0.1:3000；缺少协议时默认按 http 处理。
function normalizeBaseUrl(baseUrl) {
  if (!baseUrl) {
    throw new Error("config.json must include baseUrl");
  }

  const withProtocol = /^https?:\/\//i.test(baseUrl) ? baseUrl : `http://${baseUrl}`;
  return new URL(withProtocol);
}

async function loadConfig() {
  const raw = await readFile(configPath, "utf8");
  const parsed = JSON.parse(raw);

  return {
    host: parsed.host ?? "127.0.0.1",
    port: Number(parsed.port ?? 8199),
    baseUrl: normalizeBaseUrl(parsed.baseUrl)
  };
}

// 先完整收集 Claude Code 发来的请求体，这样可以同时用于日志和转发。
function collectRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];

    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// 转发请求/响应 header 时，过滤掉代理不应该传递的连接级 header。
function forwardHeaders(reqHeaders) {
  const headers = {};

  for (const [name, value] of Object.entries(reqHeaders)) {
    if (!hopByHopHeaders.has(name.toLowerCase()) && value !== undefined) {
      headers[name] = value;
    }
  }

  return headers;
}

// 把 Claude Code 请求的 path/query 拼到供应商 baseUrl 上。
// 例如 baseUrl=https://api.example.com/proxy，请求 /v1/messages 会转到 /proxy/v1/messages。
function targetUrl(baseUrl, requestUrl) {
  const target = new URL(requestUrl, baseUrl);
  target.protocol = baseUrl.protocol;
  target.host = baseUrl.host;

  const basePath = baseUrl.pathname.replace(/\/$/, "");
  if (basePath && basePath !== "/") {
    target.pathname = `${basePath}${target.pathname}`;
  }

  return target;
}

// 日志需要可读文本；真正的二进制内容不展开，但小块文本错误要尽量保留。
function printableBody(buffer, headers) {
  if (!buffer.length) {
    return "";
  }

  const contentType = String(headers["content-type"] ?? headers["Content-Type"] ?? "");
  if (contentType.startsWith("application/octet-stream")) {
    const text = buffer.toString("utf8");
    if (buffer.length <= 8192 && isReadableText(text)) {
      return text;
    }

    return `<${buffer.length} binary bytes>`;
  }

  return buffer.toString("utf8");
}

// 避免把控制字符很多的真实二进制误判成文本。
function isReadableText(text) {
  return !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text);
}

async function writeLog(path, entry) {
  await appendFile(path, `${JSON.stringify(entry)}\n`, "utf8");
}

function isStaticDocsRequest(req) {
  const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
  return ["GET", "HEAD"].includes(req.method) && (requestUrl.pathname === "/api-formats" || requestUrl.pathname.startsWith("/api-formats/"));
}

async function serveStaticDocs(req, res) {
  const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");

  if (requestUrl.pathname === "/api-formats") {
    res.writeHead(308, { location: "/api-formats/" });
    res.end();
    return;
  }

  const pathname = requestUrl.pathname;
  const decodedPath = decodeURIComponent(pathname);
  const relativePath = decodedPath.endsWith("/") ? `${decodedPath.slice(1)}index.html` : decodedPath.slice(1);
  const filePath = normalize(join(publicRoot, relativePath));
  const publicRelation = relative(publicRoot, filePath);

  if (publicRelation.startsWith("..") || publicRelation === "" || publicRelation.startsWith("/")) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  try {
    const body = await readFile(filePath);
    const contentType = staticMimeTypes.get(extname(filePath).toLowerCase()) ?? "application/octet-stream";

    res.writeHead(200, {
      "content-type": contentType,
      "content-length": body.length
    });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

function writeConsole(title, entry) {
  console.log(`\n[${timestamp()}] ${title}`);
  console.log(JSON.stringify(entry, null, 2));
}

// 使用原生 http/https 发送请求，避免 fetch 对压缩响应做透明处理。
// 这样供应商返回的字节流可以尽量原样透传回 Claude Code。
function providerRequest(url, req, headers, body) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const outbound = client.request(
      url,
      {
        method: req.method,
        headers
      },
      providerResponse => resolve(providerResponse)
    );

    outbound.on("error", reject);
    if (body.length) {
      outbound.write(body);
    }
    outbound.end();
  });
}

// 一边把供应商响应写回 Claude Code，一边复制一份响应体用于日志记录。
function pipeProviderResponse(providerResponse, res) {
  return new Promise((resolve, reject) => {
    const responseChunks = [];
    const responseHeaders = forwardHeaders(providerResponse.headers);

    res.writeHead(providerResponse.statusCode ?? 502, responseHeaders);

    providerResponse.on("data", chunk => {
      responseChunks.push(chunk);
      res.write(chunk);
    });
    providerResponse.on("end", () => {
      res.end();
      resolve({
        status: providerResponse.statusCode ?? 502,
        headers: responseHeaders,
        body: Buffer.concat(responseChunks)
      });
    });
    providerResponse.on("error", reject);
  });
}

async function handleRequest(req, res, config, requestId) {
  const receivedAt = timestamp();
  const body = await collectRequestBody(req);
  const url = targetUrl(config.baseUrl, req.url ?? "/");
  const headers = forwardHeaders(req.headers);

  // 记录 Claude Code 发来的原始请求信息，以及最终会转发到的供应商地址。
  const requestEntry = {
    requestId,
    at: receivedAt,
    method: req.method,
    sourceUrl: req.url,
    targetUrl: url.toString(),
    headers: req.headers,
    body: printableBody(body, req.headers)
  };

  writeConsole("Claude Code -> LLM request", requestEntry);
  await writeLog(requestLogPath, requestEntry);

  let providerResponse;
  try {
    providerResponse = await providerRequest(url, req, headers, body);
  } catch (error) {
    // 供应商不可达时，给 Claude Code 一个明确的 502，并把失败也写进响应日志。
    const errorBody = JSON.stringify({
      error: "Failed to forward request to provider",
      message: error instanceof Error ? error.message : String(error)
    });

    res.writeHead(502, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(errorBody)
    });
    res.end(errorBody);

    const responseEntry = {
      requestId,
      at: timestamp(),
      method: req.method,
      sourceUrl: req.url,
      targetUrl: url.toString(),
      status: 502,
      headers: { "content-type": "application/json" },
      body: errorBody
    };
    writeConsole("LLM -> Claude Code response", responseEntry);
    await writeLog(responseLogPath, responseEntry);
    return;
  }

  const rawResponse = await pipeProviderResponse(providerResponse, res);

  // 响应已经传给 Claude Code，这里只负责把同一份响应内容打印并落盘。
  const responseEntry = {
    requestId,
    at: timestamp(),
    method: req.method,
    sourceUrl: req.url,
    targetUrl: url.toString(),
    status: rawResponse.status,
    headers: rawResponse.headers,
    body: printableBody(rawResponse.body, rawResponse.headers)
  };

  writeConsole("LLM -> Claude Code response", responseEntry);
  await writeLog(responseLogPath, responseEntry);
}

async function main() {
  await mkdir(projectRoot, { recursive: true });
  const config = await loadConfig();

  const server = http.createServer((req, res) => {
    if (isStaticDocsRequest(req)) {
      serveStaticDocs(req, res).catch(error => {
        const body = JSON.stringify({
          error: "Failed to serve static docs",
          message: error instanceof Error ? error.message : String(error)
        });

        res.writeHead(500, {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body)
        });
        res.end(body);
      });
      return;
    }

    const requestId = createRequestId();

    // 每个请求独立处理；未捕获异常会转成 500，避免整个代理进程退出。
    handleRequest(req, res, config, requestId).catch(async error => {
      const body = JSON.stringify({
        error: "Proxy request failed",
        message: error instanceof Error ? error.message : String(error)
      });

      res.writeHead(500, {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body)
      });
      res.end(body);

      const entry = {
        requestId,
        at: timestamp(),
        method: req.method,
        sourceUrl: req.url,
        status: 500,
        body
      };
      writeConsole("Proxy error", entry);
      await writeLog(responseLogPath, entry);
    });
  });

  server.listen(config.port, config.host, () => {
    console.log(`LLM gateway listening on http://${config.host}:${config.port}`);
    console.log(`API formats page: http://${config.host}:${config.port}/api-formats/`);
    console.log(`Forwarding to ${config.baseUrl.toString()}`);
    console.log(`Request log: ${requestLogPath}`);
    console.log(`Response log: ${responseLogPath}`);
  });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
