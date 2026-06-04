const schemaSections = additionalApiSections();

function additionalApiSections() {
  return [
    {
      eyebrow: "OpenAI",
      title: "Chat Completions API",
      meta: "POST /v1/chat/completions",
      tabs: [
        {
          label: "Request Body",
          meta: "application/json",
          fields: [
            field("model", "string", ["required"], "用于生成回复的模型 ID。", "", { example: "gpt-4.1-mini" }),
            {
              name: "messages",
              type: "object[]",
              badges: ["required"],
              description: "对话消息列表。通常包含 developer/system、user、assistant、tool 等角色消息。",
              array: true,
              oneOf: [
                {
                  label: "Developer message",
                  fields: [
                    field("role", "string", ["required"], "固定为 developer。", "developer"),
                    field("content", "string | content[]", ["required"], "开发者指令或内容片段。"),
                    field("name", "string", [], "可选参与者名称。"),
                  ],
                },
                {
                  label: "System message",
                  fields: [
                    field("role", "string", ["required"], "固定为 system。", "system"),
                    field("content", "string | content[]", ["required"], "系统级指令。"),
                    field("name", "string", [], "可选参与者名称。"),
                  ],
                },
                {
                  label: "User message",
                  fields: [
                    field("role", "string", ["required"], "固定为 user。", "user"),
                    field("content", "string | content[]", ["required"], "用户输入文本或多模态内容片段。"),
                    field("name", "string", [], "可选参与者名称。"),
                  ],
                },
                {
                  label: "Assistant message",
                  fields: [
                    field("role", "string", ["required"], "固定为 assistant。", "assistant"),
                    field("content", "string | content[]", ["nullable"], "assistant 回复内容；当仅返回工具调用时可能为空。"),
                    field("tool_calls", "object[]", [], "模型请求调用工具时返回的调用列表。"),
                    field("name", "string", [], "可选参与者名称。"),
                  ],
                },
                {
                  label: "Tool message",
                  fields: [
                    field("role", "string", ["required"], "固定为 tool。", "tool"),
                    field("content", "string | content[]", ["required"], "工具执行结果。"),
                    field("tool_call_id", "string", ["required"], "对应 assistant tool_calls 的 ID。"),
                  ],
                },
              ],
              sample: [
                { role: "developer", content: "你是一个 API 文档助手。" },
                { role: "user", content: "解释 choices[0].message。" },
              ],
            },
            field("frequency_penalty", "number", [], "正值会降低重复输出已有 token 的倾向。", "-2 到 2", { example: "0" }),
            field("max_completion_tokens", "integer", [], "限制模型最多生成的 completion token 数。", "", { example: "512" }),
            field("presence_penalty", "number", [], "正值会鼓励模型谈到新主题。", "-2 到 2", { example: "0" }),
            {
              name: "response_format",
              type: "object",
              description: "指定输出格式，例如普通文本或 JSON schema/object。",
              children: [field("type", "string", ["required"], "输出格式类型。", "text | json_object | json_schema")],
              sample: { type: "json_object" },
            },
            field("stream", "boolean", [], "为 true 时返回 chat completion chunk 事件流。", "", { example: "false" }),
            {
              name: "tools",
              type: "object[]",
              description: "模型可调用的工具列表，常见类型为 function。",
              array: true,
              children: [
                field("type", "string", ["required"], "工具类型。", "function"),
                {
                  name: "function",
                  type: "object",
                  badges: ["required"],
                  children: [
                    field("name", "string", ["required"], "函数名。"),
                    field("description", "string", [], "函数说明。"),
                    field("parameters", "object", [], "函数参数 JSON Schema。"),
                  ],
                },
              ],
              sample: [{ type: "function", function: { name: "lookup_schema", parameters: { type: "object", properties: {} } } }],
            },
            field("tool_choice", "string | object", [], "控制工具调用策略，例如 auto、none、required 或指定函数。", "", { example: "auto" }),
            field("temperature", "number", [], "采样温度，值越高输出越随机。", "0 到 2", { example: "1" }),
            field("top_p", "number", [], "核采样参数。", "0 到 1", { example: "1" }),
          ],
        },
        {
          label: "Response Body",
          meta: "chat.completion",
          fields: [
            field("id", "string", ["required"], "chat completion 的唯一 ID。"),
            field("object", "string", ["required"], "对象类型。", "chat.completion"),
            field("created", "integer", ["required"], "创建时间戳，单位为秒。"),
            field("model", "string", ["required"], "实际使用的模型 ID。"),
            {
              name: "choices",
              type: "object[]",
              badges: ["required"],
              array: true,
              description: "候选回复列表。",
              children: [
                field("index", "integer", ["required"], "候选项索引。"),
                field("finish_reason", "string", ["required", "nullable"], "停止原因，如 stop、length、tool_calls、content_filter。"),
                {
                  name: "message",
                  type: "object",
                  badges: ["required"],
                  children: [
                    field("role", "string", ["required"], "固定为 assistant。", "assistant"),
                    field("content", "string", ["nullable"], "模型最终返回文本。"),
                    field("tool_calls", "object[]", ["nullable"], "模型请求调用工具时返回。"),
                  ],
                },
              ],
            },
            openaiUsageField(),
          ],
        },
      ],
    },
    {
      eyebrow: "OpenAI",
      title: "Responses API",
      meta: "POST /v1/responses",
      tabs: [
        {
          label: "Request Body",
          meta: "application/json",
          fields: [
            field("model", "string", ["required"], "用于生成 response 的模型 ID。", "", { example: "gpt-5-mini" }),
            {
              name: "input",
              type: "string | object[]",
              badges: ["required"],
              description: "输入内容。可以是字符串，也可以是带 role/content parts 的消息数组。",
              array: true,
              oneOf: [
                {
                  label: "Input message",
                  fields: [
                    field("role", "string", ["required"], "消息角色。", "user | assistant | developer | system"),
                    field("content", "string | content[]", ["required"], "文本或多模态 input content。"),
                  ],
                },
                {
                  label: "Tool result item",
                  fields: [
                    field("type", "string", ["required"], "输入项类型。"),
                    field("call_id", "string", ["required"], "对应工具调用 ID。"),
                    field("output", "string", ["required"], "工具结果。"),
                  ],
                },
              ],
              sample: [{ role: "user", content: [{ type: "input_text", text: "解释 output_text。" }] }],
            },
            field("instructions", "string", [], "插入到模型上下文中的系统/开发者指令。", "", { example: "你是一个 API 文档助手。" }),
            field("max_output_tokens", "integer", [], "本次 response 最多输出 token 数。", "", { example: "512" }),
            field("stream", "boolean", [], "为 true 时返回 response 事件流。", "", { example: "false" }),
            {
              name: "text",
              type: "object",
              description: "文本输出配置，例如输出格式。",
              children: [
                {
                  name: "format",
                  type: "object",
                  children: [field("type", "string", [], "输出格式类型。", "text | json_object | json_schema")],
                },
              ],
              sample: { format: { type: "text" } },
            },
            {
              name: "tools",
              type: "object[]",
              description: "可用工具列表，可包含内置工具或自定义 function。",
              array: true,
              children: [field("type", "string", ["required"], "工具类型。")],
              sample: [{ type: "function", name: "lookup_schema", parameters: { type: "object", properties: {} } }],
            },
          ],
        },
        {
          label: "Response Body",
          meta: "response",
          fields: [
            field("id", "string", ["required"], "response 的唯一 ID。"),
            field("object", "string", ["required"], "对象类型。", "response"),
            field("created_at", "integer", ["required"], "创建时间戳，单位为秒。"),
            field("model", "string", ["required"], "实际使用的模型 ID。"),
            field("status", "string", ["required"], "response 状态。", "completed | failed | in_progress | incomplete"),
            {
              name: "output",
              type: "object[]",
              badges: ["required"],
              array: true,
              description: "模型输出项目列表。文本消息通常在 message.content 中。",
              children: [
                field("type", "string", ["required"], "输出项类型，如 message、function_call 等。"),
                field("id", "string", [], "输出项 ID。"),
                field("status", "string", [], "输出项状态。"),
                field("role", "string", [], "消息角色，message 项通常为 assistant。"),
                {
                  name: "content",
                  type: "object[]",
                  description: "输出内容片段。",
                  array: true,
                  children: [
                    field("type", "string", ["required"], "内容片段类型。", "output_text"),
                    field("text", "string", ["required"], "最终文本。"),
                  ],
                },
              ],
            },
            {
              name: "usage",
              type: "object",
              description: "Token 用量统计。",
              children: [
                field("input_tokens", "integer", [], "输入 token 数。"),
                field("output_tokens", "integer", [], "输出 token 数。"),
                field("total_tokens", "integer", [], "总 token 数。"),
              ],
            },
          ],
        },
      ],
    },
    {
      eyebrow: "Anthropic",
      title: "Messages API",
      meta: "POST /v1/messages",
      tabs: [
        {
          label: "Request Body",
          meta: "application/json",
          fields: [
            field("model", "string", ["required"], "Claude 模型名。", "", { example: "claude-sonnet-4-20250514" }),
            field("max_tokens", "integer", ["required"], "本次最多生成 token 数。", "", { example: "512" }),
            {
              name: "messages",
              type: "object[]",
              badges: ["required"],
              description:
                "对话消息列表。常规系统提示使用顶层 system 字段；中途 role 为 system 的消息只适用于支持该能力的模型，并受位置限制。",
              array: true,
              oneOf: [
                {
                  label: "User message",
                  fields: [
                    field("role", "string", ["required"], "固定为 user。", "user"),
                    field("content", "string | block[]", ["required"], "用户消息，可为字符串或 content block 数组。"),
                  ],
                },
                {
                  label: "Assistant message",
                  fields: [
                    field("role", "string", ["required"], "固定为 assistant。", "assistant"),
                    field("content", "string | block[]", ["required"], "assistant 消息内容。"),
                  ],
                },
                {
                  label: "System message",
                  fields: [
                    field(
                      "role",
                      "string",
                      ["required", "limited"],
                      "固定为 system。仅用于中途追加系统指令，不能作为第一条消息替代顶层 system；通常需要紧跟 user 消息，并且只适用于支持该能力的 Claude 模型。",
                      "system"
                    ),
                    field("content", "string | block[]", ["required"], "中途系统指令内容，可为字符串或 content block 数组。"),
                  ],
                },
              ],
              sample: [{ role: "user", content: [{ type: "text", text: "解释 stop_reason。" }] }],
            },
            field("system", "string | block[]", [], "系统提示，作为顶层字段传入。", "", { example: "你是一个 API 文档助手。" }),
            field("temperature", "number", [], "采样温度。", "0 到 1", { example: "1" }),
            field("top_p", "number", [], "核采样参数。", "", { example: "0.9" }),
            field("stop_sequences", "string[]", [], "自定义停止序列。", "", { example: "[\"END\"]" }),
            {
              name: "tools",
              type: "object[]",
              description: "可供 Claude 调用的工具定义。",
              array: true,
              children: [
                field("name", "string", ["required"], "工具名。"),
                field("description", "string", [], "工具说明。"),
                field("input_schema", "object", ["required"], "工具输入 JSON Schema。"),
              ],
              sample: [{ name: "lookup_schema", description: "查询接口 schema", input_schema: { type: "object", properties: {} } }],
            },
            field("tool_choice", "object", [], "控制工具调用策略。"),
            field("stream", "boolean", [], "为 true 时返回流式事件。", "", { example: "false" }),
          ],
        },
        {
          label: "Response Body",
          meta: "message",
          fields: [
            field("id", "string", ["required"], "message 的唯一 ID。"),
            field("type", "string", ["required"], "对象类型。", "message"),
            field("role", "string", ["required"], "固定为 assistant。", "assistant"),
            field("model", "string", ["required"], "实际使用的模型名。"),
            {
              name: "content",
              type: "block[]",
              badges: ["required"],
              array: true,
              description: "Claude 返回的内容块数组。",
              oneOf: [
                {
                  label: "Text block",
                  fields: [
                    field("type", "string", ["required"], "固定为 text。", "text"),
                    field("text", "string", ["required"], "文本内容。"),
                  ],
                },
                {
                  label: "Tool use block",
                  fields: [
                    field("type", "string", ["required"], "固定为 tool_use。", "tool_use"),
                    field("id", "string", ["required"], "工具调用 ID。"),
                    field("name", "string", ["required"], "工具名。"),
                    field("input", "object", ["required"], "工具输入参数。"),
                  ],
                },
              ],
              sample: [{ type: "text", text: "stop_reason 表示 Claude 为什么停止生成。" }],
            },
            field("stop_reason", "string", ["required", "nullable"], "停止原因。", "end_turn | max_tokens | stop_sequence | tool_use"),
            field("stop_sequence", "string", ["nullable"], "命中的停止序列；未命中时为 null。"),
            {
              name: "usage",
              type: "object",
              badges: ["required"],
              description: "Token 用量统计。",
              children: [
                field("input_tokens", "integer", ["required"], "输入 token 数。"),
                field("output_tokens", "integer", ["required"], "输出 token 数。"),
              ],
            },
          ],
        },
      ],
    },
  ];
}

function field(name, type, badges = [], description = "", values = "", extra = {}) {
  return { name, type, badges, description, values, ...extra };
}

function usageField() {
  return {
    name: "usage",
    type: "object",
    badges: [],
    description: "本次请求的 token 用量统计。",
    children: [
      field("completion_tokens", "integer", ["required"], "生成回复消耗的 token 数。"),
      field("prompt_tokens", "integer", ["required"], "输入 prompt 的 token 数，等于缓存命中与未命中的 token 之和。"),
      field("prompt_cache_hit_tokens", "integer", ["required"], "命中上下文缓存的 prompt token 数。"),
      field("prompt_cache_miss_tokens", "integer", ["required"], "未命中上下文缓存的 prompt token 数。"),
      field("total_tokens", "integer", ["required"], "prompt 与 completion token 总数。"),
      {
        name: "completion_tokens_details",
        type: "object",
        badges: [],
        description: "completion token 的细分统计。",
        children: [field("reasoning_tokens", "integer", [], "thinking mode 中用于推理的 token 数。")],
      },
    ],
  };
}

function openaiUsageField() {
  return {
    name: "usage",
    type: "object",
    description: "Token 用量统计。",
    children: [
      field("prompt_tokens", "integer", [], "输入 prompt token 数。"),
      field("completion_tokens", "integer", [], "输出 completion token 数。"),
      field("total_tokens", "integer", [], "总 token 数。"),
    ],
  };
}

function logprobField() {
  return {
    name: "content",
    type: "object[]",
    badges: ["nullable"],
    description: "输出 token 对数概率列表。",
    array: true,
    children: [
      field("token", "string", ["required"], "输出 token。"),
      field("logprob", "number", ["required"], "该 token 的对数概率。"),
      field("bytes", "integer[]", ["required", "nullable"], "token 的 UTF-8 字节表示。"),
      {
        name: "top_logprobs",
        type: "object[]",
        badges: ["required"],
        description: "该位置概率最高的若干 token 及其概率。",
        array: true,
        children: [
          field("token", "string", ["required"], "候选 token。"),
          field("logprob", "number", ["required"], "候选 token 的对数概率。"),
          field("bytes", "integer[]", ["required", "nullable"], "候选 token 的 UTF-8 字节表示。"),
        ],
      },
    ],
  };
}

function renderSchema() {
  const root = document.querySelector("#api-schema-root");
  if (!root) return;
  root.innerHTML = schemaSections.map(renderSection).join("");
  root.querySelectorAll(".schema-block").forEach((block) => block.removeAttribute("open"));
  root.removeAttribute("data-loading");
}

function renderSection(section, index) {
  const body = section.tabs ? renderSectionTabs(section.tabs, `section-${index}`) : renderFieldList(section.fields, index);
  return `
    <article class="openapi-schema-panel">
      <details class="schema-block">
        <summary class="schema-block-summary">
          <span>
            <span class="schema-block-eyebrow">${escapeHtml(section.eyebrow)}</span>
            <strong>${escapeHtml(section.title)}</strong>
          </span>
          <span class="schema-meta">${escapeHtml(section.meta)}</span>
          ${renderBadges(section.badges || [], { fallbackOptional: false })}
        </summary>
        <div class="schema-block-body">
          ${body}
        </div>
      </details>
    </article>
  `;
}

function renderFieldList(fields, key) {
  return `<div class="schema-list">${fields.map((item, itemIndex) => renderField(item, `${key}-${itemIndex}`, 0)).join("")}</div>`;
}

function renderSectionTabs(tabs, key) {
  return `
    <div class="response-tabs" data-response-tabs="${escapeHtml(key)}">
      <div class="response-tab-list" role="tablist" aria-label="Response variants">
        ${tabs
          .map(
            (tab, index) => `
              <button
                class="response-tab ${index === 0 ? "active" : ""}"
                type="button"
                role="tab"
                aria-selected="${index === 0 ? "true" : "false"}"
                data-response-tab="${escapeHtml(key)}"
                data-response-index="${index}"
              >
                <span>${escapeHtml(tab.label)}</span>
                <code>${escapeHtml(tab.meta)}</code>
              </button>
            `
          )
          .join("")}
      </div>
      ${tabs
        .map(
          (tab, index) => `
            <div
              class="response-panel ${index === 0 ? "active" : ""}"
              role="tabpanel"
              data-response-panel="${escapeHtml(key)}"
              data-response-index="${index}"
              ${index === 0 ? "" : "hidden"}
            >
              ${renderFieldList(tab.fields, `${key}-${index}`)}
            </div>
          `
        )
        .join("")}
    </div>
  `;
}

function renderField(item, key, depth) {
  const hasNested = item.children || item.oneOf;
  const tag = hasNested ? "details" : "div";
  const open = depth < 1 && hasNested ? " open" : "";
  const summary = `
    <summary class="schema-field-summary">
      <span class="schema-field-main">
        <span class="schema-toggle" aria-hidden="true"></span>
        <span class="schema-field-title"><strong>${escapeHtml(item.name)}</strong></span>
        <span class="schema-field-type">${escapeHtml(item.type)}</span>
      </span>
      <span class="schema-field-divider" aria-hidden="true"></span>
      ${renderBadges(item.badges || [])}
    </summary>
  `;
  const staticHead = `
    <div class="schema-field-summary static">
      <span class="schema-field-main">
        <span class="schema-toggle-spacer" aria-hidden="true"></span>
        <span class="schema-field-title"><strong>${escapeHtml(item.name)}</strong></span>
        <span class="schema-field-type">${escapeHtml(item.type)}</span>
      </span>
      <span class="schema-field-divider" aria-hidden="true"></span>
      ${renderBadges(item.badges || [])}
    </div>
  `;
  return `
    <${tag} class="schema-field depth-${depth}"${open}>
      ${hasNested ? summary : staticHead}
      <div class="schema-field-body">
        ${renderMetaRows(item)}
        ${
          item.sample !== undefined
            ? `<div class="schema-sample-wrap"><div class="schema-sample-label">Example</div><pre class="schema-sample"><code>${escapeHtml(JSON.stringify(item.sample, null, 2))}</code></pre></div>`
            : ""
        }
        ${item.array ? `<div class="array-marker">Array [</div>` : ""}
        ${item.oneOf ? renderOneOf(item.oneOf, `${key}-oneof`, depth + 1) : ""}
        ${item.children ? `<div class="schema-list nested-list">${item.children.map((child, index) => renderField(child, `${key}-${index}`, depth + 1)).join("")}</div>` : ""}
        ${item.array ? `<div class="array-marker close">]</div>` : ""}
      </div>
    </${tag}>
  `;
}

function renderMetaRows(item) {
  const rows = [
    item.values && ["Possible values", `<code>${escapeHtml(item.values)}</code>`],
    item.defaultValue && ["Default value", `<code>${escapeHtml(item.defaultValue)}</code>`],
    item.example && ["Example value", `<code>${escapeHtml(item.example)}</code>`],
    item.description && ["Description", escapeHtml(item.description)],
  ].filter(Boolean);

  if (!rows.length) return "";

  return `
    <div class="schema-meta-rows">
      ${rows
        .map(
          ([label, value]) => `
            <div class="schema-meta-row">
              <span>${label}</span>
              <p>${value}</p>
            </div>
          `
        )
        .join("")}
    </div>
  `;
}

function renderOneOf(groups, key, depth) {
  return `
    <div class="oneof-box" data-oneof="${escapeHtml(key)}">
      <span class="oneof-label">oneOf</span>
      <div class="oneof-tabs" role="tablist" aria-label="Message variants">
        ${groups
          .map(
            (group, groupIndex) => `
              <button
                class="oneof-tab ${groupIndex === 0 ? "active" : ""}"
                type="button"
                role="tab"
                aria-selected="${groupIndex === 0 ? "true" : "false"}"
                data-oneof-tab="${escapeHtml(key)}"
                data-oneof-index="${groupIndex}"
              >${escapeHtml(group.label)}</button>
            `
          )
          .join("")}
      </div>
      <div class="oneof-panels">
        ${groups
          .map(
            (group, groupIndex) => `
              <div
                class="oneof-panel ${groupIndex === 0 ? "active" : ""}"
                role="tabpanel"
                data-oneof-panel="${escapeHtml(key)}"
                data-oneof-index="${groupIndex}"
                ${groupIndex === 0 ? "" : "hidden"}
              >
                <div class="variant-title">
                  <strong>${escapeHtml(group.label)}</strong>
                  <span>message variant</span>
                </div>
                <div class="schema-list nested-list">
                  ${group.fields.map((item, index) => renderField(item, `${key}-${groupIndex}-${index}`, depth + 1)).join("")}
                </div>
              </div>
            `
          )
          .join("")}
      </div>
    </div>
  `;
}

function bindOneOfTabs() {
  document.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-oneof-tab]");
    if (!tab) return;

    const key = tab.dataset.oneofTab;
    const index = tab.dataset.oneofIndex;
    const box = tab.closest(".oneof-box");
    if (!box) return;

    box.querySelectorAll("[data-oneof-tab]").forEach((item) => {
      const active = item.dataset.oneofIndex === index;
      item.classList.toggle("active", active);
      item.setAttribute("aria-selected", active ? "true" : "false");
    });

    box.querySelectorAll("[data-oneof-panel]").forEach((panel) => {
      const active = panel.dataset.oneofIndex === index;
      panel.classList.toggle("active", active);
      panel.hidden = !active;
    });
  });
}

function bindResponseTabs() {
  document.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-response-tab]");
    if (!tab) return;

    const index = tab.dataset.responseIndex;
    const box = tab.closest(".response-tabs");
    if (!box) return;

    box.querySelectorAll("[data-response-tab]").forEach((item) => {
      const active = item.dataset.responseIndex === index;
      item.classList.toggle("active", active);
      item.setAttribute("aria-selected", active ? "true" : "false");
    });

    box.querySelectorAll("[data-response-panel]").forEach((panel) => {
      const active = panel.dataset.responseIndex === index;
      panel.classList.toggle("active", active);
      panel.hidden = !active;
    });
  });
}

function renderBadges(badges, options = {}) {
  const fallbackOptional = options.fallbackOptional ?? true;
  const visibleBadges = badges.length ? badges : fallbackOptional ? ["optional"] : [];
  return `<span class="schema-badges">${visibleBadges.map((badge) => `<span class="schema-badge ${escapeHtml(badge)}">${escapeHtml(badge)}</span>`).join("")}</span>`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

renderSchema();
bindOneOfTabs();
bindResponseTabs();
