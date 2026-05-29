import { readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const requestLogPath = join(projectRoot, "requests.log");
const responseLogPath = join(projectRoot, "responses.log");
const rawArgs = process.argv.slice(2);
const args = new Set(rawArgs);
const outputPath = getArgValue("--out");
const requestOutputPath = getArgValue("--request-out");
const responseOutputPath = getArgValue("--response-out");

// 这些字段足够做版本差异分析，同时避免把 authorization 和超长原文打到终端。
const DISPLAY_LIMITS = {
  betaItems: 3,
  toolNames: 5,
  notes: 4,
  error: 120,
  formattedString: 180,
};

async function main() {
  const [requestRows, responseRows] = await Promise.all([
    readJsonLines(requestLogPath),
    readJsonLines(responseLogPath),
  ]);

  const requests = requestRows.map((row, index) => analyzeRequest(row, index + 1));
  const responses = responseRows.map((row, index) => analyzeResponse(row, index + 1));
  const pairs = buildPairs(requests, responses);
  const summary = buildSummary(requests, responses, pairs);
  const errorMatches = matchErrorsToRequests(requests, responses, pairs);

  if (args.has("--json")) {
    await writeOrPrint(`${JSON.stringify({ summary, requests, responses, errorMatches }, null, 2)}\n`);
    return;
  }

  if (args.has("--format")) {
    await writeFormattedLogs(requests, responses, pairs);
    return;
  }

  await writeOrPrint(renderReport(summary, requests, responses, pairs, errorMatches));
}

async function readJsonLines(filePath) {
  let text = "";

  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  // 逐行解析 JSONL；坏行不会中断分析，而是保留一个可见的 parse_error。
  return text
    .split(/\r?\n/)
    .map((line, index) => ({ line, lineNo: index + 1 }))
    .filter(({ line }) => line.trim())
    .map(({ line, lineNo }) => {
      try {
        return { ok: true, lineNo, value: JSON.parse(line) };
      } catch (error) {
        return { ok: false, lineNo, error: error.message, rawLength: line.length };
      }
    });
}

function analyzeRequest(row, pairIndex) {
  if (!row.ok) {
    return {
      lineNo: row.lineNo,
      pairIndex,
      requestId: undefined,
      parseError: row.error,
      version: "unknown",
      notes: ["request_log_parse_error"],
    };
  }

  const log = row.value;
  const bodyText = typeof log.body === "string" ? log.body : "";
  const body = parseJson(bodyText);
  const headers = lowerCaseKeys(log.headers ?? {});
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const roles = messages.map((message) => message?.role ?? "?");
  const betaItems = splitBetaHeader(headers["anthropic-beta"]);
  const tools = Array.isArray(body?.tools) ? body.tools : [];
  const toolNames = tools.map((tool) => tool?.name).filter(Boolean);
  const systemItems = summarizeSystem(body?.system);
  const messageItems = summarizeMessages(messages);
  const messageContentTypes = messages.map((message) => contentTypeSummary(message?.content));
  const notes = [];

  if (roles.includes("system")) notes.push("messages_has_system_role");
  if (betaItems.some((item) => item.includes("mid-conversation-system"))) {
    notes.push("mid_conversation_system_beta");
  }
  if (hasStructuredOutput(body)) notes.push("structured_output");
  if (messages.some((message) => assistantToolUseWithoutThinking(message))) {
    notes.push("assistant_tool_use_without_thinking");
  }
  if (messages.some((message) => hasContentType(message?.content, "tool_result"))) {
    notes.push("has_tool_result");
  }

  return {
    lineNo: row.lineNo,
    pairIndex,
    requestId: log.requestId,
    at: log.at,
    method: log.method,
    sourceUrl: log.sourceUrl,
    targetUrl: log.targetUrl,
    version: findVersion(headers, body),
    model: body?.model ?? "",
    roles,
    rolesPattern: roles.join(">") || "-",
    messagesSystemCount: roles.filter((role) => role === "system").length,
    topLevelSystemCount: countSystem(body?.system),
    systemItems,
    betaItems,
    hasMidConversationSystemBeta: betaItems.some((item) =>
      item.includes("mid-conversation-system"),
    ),
    toolCount: tools.length,
    toolNames,
    messageItems,
    formattedBody: formatRequestBody(body),
    addedToolSignal: toolNames.includes("Workflow"),
    messageContentTypes,
    bodyBytes: Buffer.byteLength(bodyText),
    notes,
  };
}

function analyzeResponse(row, pairIndex) {
  if (!row.ok) {
    return {
      lineNo: row.lineNo,
      pairIndex,
      requestId: undefined,
      parseError: row.error,
      status: undefined,
      notes: ["response_log_parse_error"],
    };
  }

  const log = row.value;
  const bodyText = typeof log.body === "string" ? log.body : "";
  const headers = lowerCaseKeys(log.headers ?? {});
  const parsedBody = parseJson(bodyText);
  const sse = parseSseBody(bodyText);
  const errorMessage = parsedBody?.error?.message ?? (bodyText.startsWith("<") ? bodyText : "");
  const notes = [];

  if (log.status >= 400) notes.push("http_error");
  if (headers["content-type"]?.includes("application/octet-stream")) notes.push("octet_stream_body");
  if (sse.thinkingBlocks > 0) notes.push("sse_has_thinking");

  return {
    lineNo: row.lineNo,
    pairIndex,
    requestId: log.requestId,
    at: log.at,
    method: log.method,
    sourceUrl: log.sourceUrl,
    targetUrl: log.targetUrl,
    status: log.status,
    contentType: headers["content-type"] ?? "",
    errorMessage,
    inputTokens: sse.maxInputTokens,
    outputTokens: sse.maxOutputTokens,
    thinkingBlocks: sse.thinkingBlocks,
    formattedBody: formatResponseBody(bodyText, headers),
    bodyBytes: Buffer.byteLength(bodyText),
    notes,
  };
}

function buildPairs(requests, responses) {
  const responsesByRequestId = new Map();
  for (const response of responses) {
    if (response.requestId !== undefined) responsesByRequestId.set(response.requestId, response);
  }

  // 新日志使用 requestId；旧日志没有 requestId 时只能按写入顺序做近似配对。
  return new Map(
    requests.map((request) => [
      request.lineNo,
      request.requestId !== undefined
        ? responsesByRequestId.get(request.requestId)
        : responses[request.pairIndex - 1],
    ]),
  );
}

function buildSummary(requests, responses, pairs) {
  const byVersion = new Map();

  for (const request of requests) {
    const version = request.version ?? "unknown";
    if (!byVersion.has(version)) {
      byVersion.set(version, {
        version,
        requestCount: 0,
        responseErrors: 0,
        messagesSystemRequests: 0,
        midConversationBetaRequests: 0,
        topLevelSystemMax: 0,
        toolCounts: new Set(),
        tools: new Set(),
        rolePatterns: new Set(),
        notes: new Set(),
        maxRequestKb: 0,
        maxInputTokens: 0,
      });
    }

    const bucket = byVersion.get(version);
    bucket.requestCount += 1;
    if (request.messagesSystemCount > 0) bucket.messagesSystemRequests += 1;
    if (request.hasMidConversationSystemBeta) bucket.midConversationBetaRequests += 1;
    bucket.topLevelSystemMax = Math.max(bucket.topLevelSystemMax, request.topLevelSystemCount ?? 0);
    if (typeof request.toolCount === "number") bucket.toolCounts.add(request.toolCount);
    for (const name of request.toolNames ?? []) bucket.tools.add(name);
    if (request.rolesPattern) bucket.rolePatterns.add(request.rolesPattern);
    for (const note of request.notes ?? []) bucket.notes.add(note);
    bucket.maxRequestKb = Math.max(bucket.maxRequestKb, bytesToKb(request.bodyBytes));

    const response = pairs.get(request.lineNo);
    if (response?.status >= 400) bucket.responseErrors += 1;
    if (response?.inputTokens) bucket.maxInputTokens = Math.max(bucket.maxInputTokens, response.inputTokens);
  }

  return [...byVersion.values()]
    .sort((a, b) => compareVersionLabel(a.version, b.version))
    .map((bucket) => ({
      ...bucket,
      toolCounts: [...bucket.toolCounts].sort((a, b) => a - b),
      tools: [...bucket.tools].sort(),
      rolePatterns: [...bucket.rolePatterns].sort(),
      notes: [...bucket.notes].sort(),
    }));
}

function matchErrorsToRequests(requests, responses, pairs) {
  const requestsByRequestId = new Map(
    requests
      .filter((request) => request.requestId !== undefined)
      .map((request) => [request.requestId, request]),
  );

  return responses
    .filter((response) => response.status >= 400 || response.errorMessage)
    .map((response) => {
      const requestById = response.requestId !== undefined
        ? requestsByRequestId.get(response.requestId)
        : undefined;
      const requestByIndex = requestById ?? requests[response.pairIndex - 1];
      const roleMatch = response.errorMessage?.match(/messages\[(\d+)\]\.role.*?`([^`]+)`/);
      const inferredRequest = roleMatch
        ? findNearbyRequestWithRole(requests, response, Number(roleMatch[1]), roleMatch[2])
        : undefined;

      // 老日志没有 requestId，并发时只能用“同序号”和“错误文本反推”两条线索辅助定位。
      return {
        responseLine: response.lineNo,
        status: response.status,
        error: response.errorMessage,
        responseAt: response.at,
        requestId: response.requestId,
        pairedRequestLine: requestByIndex?.lineNo,
        inferredRequestLine: inferredRequest?.lineNo,
        inferredVersion: inferredRequest?.version ?? requestByIndex?.version ?? "unknown",
        inferredRoles: inferredRequest?.rolesPattern ?? requestByIndex?.rolesPattern ?? "-",
      };
    });
}

function findNearbyRequestWithRole(requests, response, roleIndex, role) {
  const responseTime = Date.parse(response.at);

  return requests.find((request) => {
    const requestTime = Date.parse(request.at);
    const timeClose = Number.isFinite(responseTime) && Number.isFinite(requestTime)
      ? Math.abs(responseTime - requestTime) <= 15_000
      : true;

    return timeClose && request.roles?.[roleIndex] === role;
  });
}

function renderReport(summary, requests, responses, pairs, errorMatches) {
  const lines = [];
  const write = (line = "") => lines.push(line);

  write("LLM Gateway Log Analyzer");
  write(`requests=${requests.length} responses=${responses.length}`);
  write();

  write("版本汇总");
  renderTable(
    [
      "version",
      "req",
      "err",
      "msg.system",
      "mid-beta",
      "top.sys",
      "tools",
      "maxKB",
      "maxInTok",
      "notes",
    ],
    summary.map((row) => [
      row.version,
      row.requestCount,
      row.responseErrors,
      row.messagesSystemRequests,
      row.midConversationBetaRequests,
      row.topLevelSystemMax,
      row.toolCounts.join(",") || "-",
      row.maxRequestKb,
      row.maxInputTokens || "-",
      compact(row.notes, DISPLAY_LIMITS.notes),
    ]),
  ).forEach(write);
  write();

  write("关键差异");
  for (const line of buildDiffLines(summary)) write(`- ${line}`);
  write();

  write("请求明细");
  renderTable(
    ["#", "time", "ver", "status", "roles", "msgSys", "midBeta", "topSys", "tools", "KB", "notes"],
    requests
      .filter((request) => request.method === "POST")
      .map((request) => {
        const response = pairs.get(request.lineNo);
        return [
          request.lineNo,
          shortTime(request.at),
          request.version,
          response?.status ?? "?",
          request.rolesPattern,
          request.messagesSystemCount,
          yesNo(request.hasMidConversationSystemBeta),
          request.topLevelSystemCount,
          request.toolCount,
          bytesToKb(request.bodyBytes),
          compact(request.notes, DISPLAY_LIMITS.notes),
        ];
      }),
  ).forEach(write);
  write();

  write("异常响应");
  if (errorMatches.length === 0) {
    write("- none");
  } else {
    renderTable(
      ["resp#", "status", "pairedReq#", "inferredReq#", "ver", "roles", "error"],
      errorMatches.map((match) => [
        match.responseLine,
        match.status,
        match.pairedRequestLine ?? "-",
        match.inferredRequestLine ?? "-",
        match.inferredVersion,
        match.inferredRoles,
        truncate(match.error, DISPLAY_LIMITS.error),
      ]),
    ).forEach(write);
  }
  write();

  write("提示: 新日志会用 requestId 精确配对；旧日志没有 requestId 时，pairedReq# 只能按行号近似，inferredReq# 会根据错误文本和时间窗口反推。");

  return `${lines.join("\n")}\n`;
}

function renderStructureReport(requests, responses, pairs) {
  const lines = [];
  const write = (line = "") => lines.push(line);
  const postRequests = requests.filter((request) => request.method === "POST");
  let previousSnapshot = undefined;

  write("LLM Gateway Message Structure Report");
  write(`postRequests=${postRequests.length} responses=${responses.length}`);
  write("说明: 只保留结构、计数、短预览和差异，不展开完整正文和密钥。");
  write();

  for (const request of postRequests) {
    const response = pairs.get(request.lineNo);
    const snapshot = buildStructureSnapshot(request);
    const diff = previousSnapshot ? diffSnapshots(previousSnapshot, snapshot) : { added: [], removed: [] };

    write(`request#${request.lineNo} ${shortTime(request.at)} version=${request.version} status=${response?.status ?? "?"} model=${request.model || "-"}`);
    write(`url=${request.sourceUrl ?? "-"} requestId=${request.requestId ?? "-"} bodyKB=${bytesToKb(request.bodyBytes)}`);
    write(`roles=${request.rolesPattern} notes=${compact(request.notes, DISPLAY_LIMITS.notes)}`);

    write("beta:");
    writeIndentedList(write, request.betaItems, "  ", "- none");

    write("system:");
    if ((request.systemItems ?? []).length === 0) {
      write("  - none");
    } else {
      for (const item of request.systemItems) {
        write(`  - [${item.index}] type=${item.type} chars=${item.chars} cc_version=${item.ccVersion ?? "-"} preview=${item.preview}`);
      }
    }

    write("tools:");
    if ((request.toolNames ?? []).length === 0) {
      write("  - none");
    } else {
      write(`  count=${request.toolCount}`);
      for (const name of request.toolNames) write(`  - ${name}`);
    }

    write("messages:");
    if ((request.messageItems ?? []).length === 0) {
      write("  - none");
    } else {
      for (const message of request.messageItems) {
        write(`  - [${message.index}] role=${message.role} blocks=${message.blockTypes.join(",") || "-"} chars=${message.totalChars}`);
        for (const block of message.blocks) {
          write(`      * ${formatBlock(block)}`);
        }
      }
    }

    write("diff-from-previous-post:");
    if (!previousSnapshot) {
      write("  first POST request");
    } else {
      if (diff.added.length === 0 && diff.removed.length === 0) write("  no structural changes");
      for (const item of diff.added) write(`  + ${item}`);
      for (const item of diff.removed) write(`  - ${item}`);
    }

    if (response?.status >= 400 || response?.errorMessage) {
      write(`response-error: status=${response.status} ${truncate(response.errorMessage, DISPLAY_LIMITS.error)}`);
    }

    write("");
    previousSnapshot = snapshot;
  }

  return `${lines.join("\n")}\n`;
}

async function writeFormattedLogs(requests, responses, pairs) {
  const formattedRequests = renderFormattedRequests(requests, pairs);
  const formattedResponses = renderFormattedResponses(responses);

  if (requestOutputPath || responseOutputPath) {
    await writeToFile(requestOutputPath ?? "formatted-requests.log", formattedRequests);
    await writeToFile(responseOutputPath ?? "formatted-responses.log", formattedResponses);
    return;
  }

  if (outputPath) {
    await writeOrPrint(renderFormattedCombinedLog(requests, responses, pairs));
    return;
  }

  process.stdout.write(renderFormattedCombinedLog(requests, responses, pairs));
}

function renderFormattedCombinedLog(requests, responses, pairs) {
  return `${JSON.stringify({
    requests: buildFormattedRequestEntries(requests, pairs),
    responses: buildFormattedResponseEntries(responses),
  }, null, 2)}\n`;
}

function renderFormattedRequests(requests, pairs) {
  return `${JSON.stringify(buildFormattedRequestEntries(requests, pairs), null, 2)}\n`;
}

function renderFormattedResponses(responses) {
  return `${JSON.stringify(buildFormattedResponseEntries(responses), null, 2)}\n`;
}

function buildFormattedRequestEntries(requests, pairs) {
  const entries = requests
    .filter((request) => request.method === "POST")
    .map((request) => {
      const response = pairs.get(request.lineNo);

      // `_log` 是代理日志自己的定位信息；其余字段尽量保持请求 body 原结构。
      return {
        _log: {
          requestLine: request.lineNo,
          requestId: request.requestId ?? null,
          at: request.at,
          version: request.version,
          status: response?.status ?? null,
          sourceUrl: request.sourceUrl,
          targetUrl: request.targetUrl,
          roles: request.roles,
          notes: request.notes,
          error: response?.errorMessage ? truncate(response.errorMessage, DISPLAY_LIMITS.error) : null,
        },
        ...request.formattedBody,
      };
    });

  return entries;
}

function buildFormattedResponseEntries(responses) {
  return responses.map((response) => ({
    _log: {
      responseLine: response.lineNo,
      requestId: response.requestId ?? null,
      at: response.at,
      status: response.status ?? null,
      sourceUrl: response.sourceUrl,
      targetUrl: response.targetUrl,
      contentType: response.contentType,
      notes: response.notes,
    },
    body: response.formattedBody,
  }));
}

function summarizeSystem(system) {
  const items = Array.isArray(system)
    ? system
    : typeof system === "string" && system
      ? [{ type: "text", text: system }]
      : [];

  return items.map((item, index) => {
    const text = typeof item === "string" ? item : item?.text ?? "";
    return {
      index,
      type: typeof item === "string" ? "text" : item?.type ?? typeof item,
      chars: text.length,
      ccVersion: text.match(/cc_version=([0-9.]+)/)?.[1],
      preview: previewText(text),
    };
  });
}

function summarizeMessages(messages) {
  return messages.map((message, index) => {
    const blocks = summarizeContentBlocks(message?.content);

    return {
      index,
      role: message?.role ?? "?",
      blockTypes: blocks.map((block) => block.type),
      blocks,
      totalChars: blocks.reduce((total, block) => total + (block.chars ?? 0), 0),
    };
  });
}

function summarizeContentBlocks(content) {
  if (typeof content === "string") {
    return [{
      type: "text",
      chars: content.length,
      preview: previewText(content),
    }];
  }

  if (!Array.isArray(content)) {
    return [{
      type: typeof content,
      chars: 0,
      preview: "-",
    }];
  }

  return content.map((block) => summarizeBlock(block));
}

function summarizeBlock(block) {
  const type = block?.type ?? typeof block;

  if (type === "text") {
    return {
      type,
      chars: String(block?.text ?? "").length,
      preview: previewText(block?.text ?? ""),
    };
  }

  if (type === "thinking") {
    return {
      type,
      chars: String(block?.thinking ?? "").length,
      hasSignature: Boolean(block?.signature),
      preview: previewText(block?.thinking ?? ""),
    };
  }

  if (type === "tool_use") {
    return {
      type,
      id: block?.id,
      name: block?.name,
      inputKeys: objectKeys(block?.input),
    };
  }

  if (type === "tool_result") {
    return {
      type,
      toolUseId: block?.tool_use_id,
      isError: Boolean(block?.is_error),
      contentSummary: summarizeToolResultContent(block?.content),
    };
  }

  return {
    type,
    keys: objectKeys(block),
  };
}

function summarizeToolResultContent(content) {
  if (typeof content === "string") return `text chars=${content.length} preview=${previewText(content)}`;
  if (Array.isArray(content)) return content.map((item) => item?.type ?? typeof item).join(",");
  return typeof content;
}

function formatBlock(block) {
  if (block.type === "text") return `text chars=${block.chars} preview=${block.preview}`;
  if (block.type === "thinking") {
    return `thinking chars=${block.chars} signature=${yesNo(block.hasSignature)} preview=${block.preview}`;
  }
  if (block.type === "tool_use") {
    return `tool_use name=${block.name ?? "-"} id=${block.id ?? "-"} inputKeys=${block.inputKeys.join(",") || "-"}`;
  }
  if (block.type === "tool_result") {
    return `tool_result id=${block.toolUseId ?? "-"} error=${yesNo(block.isError)} content=${block.contentSummary}`;
  }
  return `${block.type} keys=${(block.keys ?? []).join(",") || "-"}`;
}

function buildStructureSnapshot(request) {
  const keys = new Set();

  keys.add(`version:${request.version}`);
  keys.add(`roles:${request.rolesPattern}`);
  keys.add(`system.count:${request.topLevelSystemCount}`);
  for (const item of request.systemItems ?? []) {
    if (item.ccVersion) keys.add(`system.cc_version:${item.ccVersion}`);
  }
  for (const beta of request.betaItems ?? []) keys.add(`beta:${beta}`);
  for (const tool of request.toolNames ?? []) keys.add(`tool:${tool}`);
  for (const message of request.messageItems ?? []) {
    keys.add(`message.${message.index}.role:${message.role}`);
    keys.add(`message.${message.index}.blocks:${message.blockTypes.join(",") || "-"}`);
    for (const block of message.blocks) {
      if (block.type === "tool_use") keys.add(`message.${message.index}.tool_use:${block.name}`);
      if (block.type === "tool_result") keys.add(`message.${message.index}.tool_result:${block.toolUseId}`);
    }
  }

  return keys;
}

function diffSnapshots(previous, current) {
  const added = [...current].filter((item) => !previous.has(item)).sort();
  const removed = [...previous].filter((item) => !current.has(item)).sort();

  return {
    added: compactDiffItems(added, "tool:"),
    removed: compactDiffItems(removed, "tool:"),
  };
}

function compactDiffItems(items, prefix) {
  const matched = items.filter((item) => item.startsWith(prefix));
  const other = items.filter((item) => !item.startsWith(prefix));
  if (matched.length === 0) return other;

  const names = matched.map((item) => item.slice(prefix.length));
  return [
    ...other,
    `${prefix.slice(0, -1)}s(${names.length}):${compact(names, 12)}`,
  ];
}

function buildDiffLines(summary) {
  const lines = [];
  const versions = new Map(summary.map((row) => [row.version, row]));
  const v150 = versions.get("2.1.150");
  const v153 = versions.get("2.1.153");
  const v156 = versions.get("2.1.156");

  if (v156?.messagesSystemRequests) {
    lines.push("2.1.156 出现 messages[].role=system；这是 DeepSeek 报 `messages[1].role` 不支持的直接线索。");
  }
  if (v156?.midConversationBetaRequests) {
    lines.push("2.1.156 带了 mid-conversation-system beta，和 system 进入 messages 同时出现。");
  }
  if (v153 && v150) {
    const addedTools = v153.tools.filter((name) => !v150.tools.includes(name));
    if (addedTools.length > 0) {
      lines.push(`2.1.153 相比 2.1.150 多了工具: ${compact(addedTools, DISPLAY_LIMITS.toolNames)}。`);
    }
  }
  if (v153?.notes.includes("assistant_tool_use_without_thinking")) {
    lines.push("2.1.153 有 assistant tool_use 历史里缺 thinking 的请求，可继续对照 DeepSeek reasoning_content 机制。");
  }
  if (lines.length === 0) lines.push("没有从当前日志中识别出明显版本差异。");

  return lines;
}

function parseJson(text) {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function parseSseBody(text) {
  const result = {
    maxInputTokens: 0,
    maxOutputTokens: 0,
    thinkingBlocks: 0,
  };

  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data: ")) continue;
    const payload = parseJson(line.slice(6));
    if (!payload) continue;

    const usage = payload.usage ?? payload.message?.usage;
    if (usage?.input_tokens) result.maxInputTokens = Math.max(result.maxInputTokens, usage.input_tokens);
    if (usage?.output_tokens) result.maxOutputTokens = Math.max(result.maxOutputTokens, usage.output_tokens);
    if (payload.content_block?.type === "thinking") result.thinkingBlocks += 1;
  }

  return result;
}

function lowerCaseKeys(object) {
  return Object.fromEntries(
    Object.entries(object).map(([key, value]) => [key.toLowerCase(), value]),
  );
}

function splitBetaHeader(value) {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function findVersion(headers, body) {
  const userAgent = headers["user-agent"] ?? "";
  const uaMatch = userAgent.match(/claude-cli\/([0-9.]+)/);
  if (uaMatch) return uaMatch[1];

  const systemText = Array.isArray(body?.system)
    ? body.system.map((item) => item?.text ?? "").join("\n")
    : typeof body?.system === "string"
      ? body.system
      : "";
  const systemMatch = systemText.match(/cc_version=([0-9.]+)/);
  return systemMatch?.[1] ?? "unknown";
}

function countSystem(system) {
  if (Array.isArray(system)) return system.length;
  if (typeof system === "string" && system) return 1;
  return 0;
}

function hasStructuredOutput(body) {
  return Boolean(body?.response_format || body?.metadata?.structured_output || body?.thinking?.type);
}

function contentTypeSummary(content) {
  if (Array.isArray(content)) {
    return content.map((item) => item?.type ?? typeof item).join(",");
  }
  return typeof content;
}

function hasContentType(content, type) {
  return Array.isArray(content) && content.some((item) => item?.type === type);
}

function assistantToolUseWithoutThinking(message) {
  if (message?.role !== "assistant" || !Array.isArray(message.content)) return false;
  return hasContentType(message.content, "tool_use") && !hasContentType(message.content, "thinking");
}

function bytesToKb(bytes) {
  return Math.round((bytes ?? 0) / 1024);
}

function compareVersionLabel(a, b) {
  if (a === "unknown") return 1;
  if (b === "unknown") return -1;
  return a.localeCompare(b, undefined, { numeric: true });
}

function shortTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(11, 19);
}

function yesNo(value) {
  return value ? "yes" : "no";
}

function compact(values, limit) {
  const list = [...(values ?? [])].filter(Boolean);
  if (list.length <= limit) return list.join(",") || "-";
  return `${list.slice(0, limit).join(",")} +${list.length - limit}`;
}

function objectKeys(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.keys(value).sort();
}

function previewText(value, limit = 80) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "-";
  return truncate(text, limit);
}

function writeIndentedList(write, values, prefix, emptyText) {
  const list = [...(values ?? [])].filter(Boolean);
  if (list.length === 0) {
    write(`${prefix}${emptyText}`);
    return;
  }

  for (const value of list) write(`${prefix}- ${value}`);
}

function formatRequestBody(body) {
  if (!body || typeof body !== "object") return {};

  const formatted = truncateLongValues(body);

  // tools 的 schema 通常极长；保留工具名和字段存在感，避免格式化日志被 schema 淹没。
  if (Array.isArray(body.tools)) {
    formatted.tools = body.tools.map((tool) => tool?.name ?? "<unnamed tool>");
  }

  // metadata 里常有设备或账号标识；结构报告里只需要知道它存在。
  if (formatted.metadata?.user_id) {
    formatted.metadata.user_id = "<redacted>";
  }

  return formatted;
}

function formatResponseBody(bodyText, headers) {
  const parsed = parseJson(bodyText);
  if (parsed) return truncateLongValues(parsed);

  const contentType = headers["content-type"] ?? "";
  if (contentType.includes("text/event-stream") || bodyText.startsWith("event:")) {
    return formatSseResponse(bodyText);
  }

  if (!bodyText) return "";
  return truncateForJson(bodyText);
}

function formatSseResponse(bodyText) {
  const result = {
    type: "event-stream",
    message: null,
    content_blocks: [],
    usage: null,
    stop_reason: null,
    events: {},
  };
  const blocks = new Map();

  for (const line of bodyText.split(/\r?\n/)) {
    if (line.startsWith("event: ")) {
      const eventName = line.slice("event: ".length);
      result.events[eventName] = (result.events[eventName] ?? 0) + 1;
      continue;
    }

    if (!line.startsWith("data: ")) continue;
    const payload = parseJson(line.slice("data: ".length));
    if (!payload) continue;

    if (payload.type === "message_start") {
      result.message = truncateLongValues(payload.message);
    }

    if (payload.type === "message_delta") {
      result.stop_reason = payload.delta?.stop_reason ?? result.stop_reason;
      result.usage = truncateLongValues(payload.usage ?? result.usage);
    }

    if (payload.type === "content_block_start") {
      blocks.set(payload.index, {
        index: payload.index,
        type: payload.content_block?.type,
        text: "",
        thinking: "",
        input_json: "",
        signature: payload.content_block?.signature ? "<present>" : undefined,
      });
    }

    if (payload.type === "content_block_delta") {
      const block = blocks.get(payload.index) ?? { index: payload.index };
      const delta = payload.delta ?? {};
      if (delta.text) block.text = `${block.text ?? ""}${delta.text}`;
      if (delta.thinking) block.thinking = `${block.thinking ?? ""}${delta.thinking}`;
      if (delta.partial_json) block.input_json = `${block.input_json ?? ""}${delta.partial_json}`;
      if (delta.signature) block.signature = "<present>";
      blocks.set(payload.index, block);
    }
  }

  result.content_blocks = [...blocks.values()].map((block) => truncateLongValues(block));
  return result;
}

function truncateLongValues(value) {
  if (typeof value === "string") {
    return truncateForJson(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => truncateLongValues(item));
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, truncateLongValues(item)]),
    );
  }

  return value;
}

function truncateForJson(value) {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= DISPLAY_LIMITS.formattedString) return normalized;
  return `${normalized.slice(0, DISPLAY_LIMITS.formattedString)}... <omitted ${normalized.length - DISPLAY_LIMITS.formattedString} chars>`;
}

function truncate(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit - 1)}...` : text;
}

function renderTable(headers, rows) {
  const lines = [];
  const table = [headers, ...rows].map((row) => row.map((cell) => String(cell ?? "")));
  const widths = headers.map((_, column) =>
    Math.max(...table.map((row) => stripAnsi(row[column]).length)),
  );

  for (const [index, row] of table.entries()) {
    const line = row
      .map((cell, column) => cell.padEnd(widths[column]))
      .join("  ")
      .trimEnd();
    lines.push(line);
    if (index === 0) {
      lines.push(widths.map((width) => "-".repeat(width)).join("  "));
    }
  }

  return lines;
}

function stripAnsi(text) {
  return String(text).replace(/\u001b\[[0-9;]*m/g, "");
}

function getArgValue(name) {
  const index = rawArgs.indexOf(name);
  if (index === -1) return undefined;
  const value = rawArgs[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a file path`);
  }
  return value;
}

async function writeOrPrint(text) {
  if (!outputPath) {
    process.stdout.write(text);
    return;
  }

  const fullPath = isAbsolute(outputPath) ? outputPath : join(projectRoot, outputPath);
  await writeFile(fullPath, text, "utf8");
  process.stdout.write(`分析结果已写入 ${fullPath}\n`);
}

async function writeToFile(filePath, text) {
  const fullPath = isAbsolute(filePath) ? filePath : join(projectRoot, filePath);
  await writeFile(fullPath, text, "utf8");
  process.stdout.write(`分析结果已写入 ${fullPath}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
