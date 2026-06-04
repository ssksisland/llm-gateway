# LLM Gateway

本项目主要用于分析 agent 与 LLM 之间的 request 和 response 消息格式，帮助观察不同客户端、模型或版本在消息结构、工具调用、系统提示和错误响应上的差异。

它提供一个本地 LLM 代理服务，默认监听 `127.0.0.1:8199`，接收 Claude Code 发来的请求，打印并记录请求日志，再把请求转发到配置的 LLM 供应商地址。供应商响应会原样返回给 Claude Code，同时打印并写入响应日志。

## 配置

编辑 `config.json`：

```json
{
  "host": "127.0.0.1",
  "port": 8199,
  "baseUrl": "https://api.anthropic.com"
}
```

如果供应商地址没有协议，例如 `127.0.0.1:3000`，服务会按 `http://127.0.0.1:3000` 处理。

## 启动

```bash
npm start
```

然后把 Claude Code 的 LLM `baseUrl` 配成：

```text
http://127.0.0.1:8199
```

## API 格式手册

启动服务后，可以在浏览器打开：

```text
http://127.0.0.1:8199/api-formats/
```

这个页面整理了 Chat Completions、OpenAI Responses 和 Anthropic Messages 的请求/响应格式，方便对照日志分析结果。

## 日志

项目目录下会生成两个日志文件：

- `requests.log`: Claude Code 发给代理的请求
- `responses.log`: LLM 供应商返回给代理的响应

每一行都是一条 JSON 日志，方便后续用脚本或 `jq` 分析。

## 分析日志

原始日志会保留完整请求和 SSE 响应，适合复盘但不适合直接阅读。可以运行：

```bash
npm run analyze
```

也可以直接写入文件：

```bash
npm run analyze:file
```

默认会生成 `analysis.log`。如果想指定文件名：

```bash
npm run analyze -- --out claude-code-diff.log
```

如果想看每条请求的结构化整理结果，运行：

```bash
npm run format:file
```

默认会分开生成两个文件：

- `formatted-requests.log`: 格式化后的请求 JSON 数组
- `formatted-responses.log`: 格式化后的响应 JSON 数组

每条请求会保留原 body 的字段结构，并在 `_log` 里补充日志定位信息；过长文本会自动省略：

```text
[
  {
    "_log": { "requestLine": 5, "version": "2.1.156", "status": 200 },
    "messages": [
      { "role": "user", "content": "... <omitted 120 chars>" }
    ],
    "model": "DeepSeek-V4-Pro"
  }
]
```

如果想自定义文件名：

```bash
npm run analyze -- --format --request-out requests.pretty.json --response-out responses.pretty.json
```

分析器会按 Claude Code 版本汇总请求差异，并标出：

- `messages` 里的角色序列，例如是否出现 `system`
- `anthropic-beta` 是否带了 `mid-conversation-system`
- top-level `system` 数量
- tools 数量和新增工具线索
- 供应商返回的错误原因

如果需要给其它工具继续处理，可以输出 JSON：

```bash
npm run analyze -- --json
```

JSON 也可以写入文件：

```bash
npm run analyze -- --json --out analysis.json
```
