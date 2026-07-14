"use strict";

const path = require("path");
const zlib = require("zlib");

const MAX_CHAT_REFERENCE_CHARS = 50000;

function toMillis(value) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return numeric < 1e12 ? Math.round(numeric * 1000) : Math.round(numeric);
}

function partToText(part) {
  if (typeof part === "string") return part;
  if (typeof part === "number" || typeof part === "boolean") return String(part);
  if (Array.isArray(part)) return part.map(partToText).filter(Boolean).join("\n");
  if (!part || typeof part !== "object") return "";
  if (typeof part.text === "string") return part.text;
  if (typeof part.value === "string") return part.value;
  if (Array.isArray(part.parts)) return partToText(part.parts);
  if (part.content && typeof part.content === "object") return partToText(part.content);
  return "";
}

function messageText(message) {
  if (!message || typeof message !== "object") return "";
  const content = message.content;
  if (typeof content === "string") return content.trim();
  if (!content || typeof content !== "object") return "";
  if (Array.isArray(content.parts)) return partToText(content.parts).trim();
  if (typeof content.text === "string") return content.text.trim();
  return partToText(content).trim();
}

function branchNodes(conversation) {
  const mapping = conversation && conversation.mapping;
  if (!mapping || typeof mapping !== "object") return [];

  const nodes = [];
  const seen = new Set();
  let currentId = conversation.current_node || conversation.currentNode;
  while (currentId && mapping[currentId] && !seen.has(currentId)) {
    seen.add(currentId);
    const node = mapping[currentId];
    nodes.unshift(node);
    currentId = node.parent;
  }

  if (nodes.some((node) => node && node.message)) return nodes;
  return Object.values(mapping).sort((left, right) => {
    const leftTime = Number(left?.message?.create_time || 0);
    const rightTime = Number(right?.message?.create_time || 0);
    return leftTime - rightTime;
  });
}

function conversationMessages(conversation) {
  const nodes = branchNodes(conversation);
  const rawMessages = nodes.length
    ? nodes.map((node) => node && node.message).filter(Boolean)
    : Array.isArray(conversation.messages)
      ? conversation.messages
      : [];

  const messages = [];
  for (const message of rawMessages) {
    const role = message?.author?.role || message?.role;
    if (role !== "user" && role !== "assistant") continue;
    if (message?.metadata?.is_visually_hidden_from_conversation) continue;
    const text = messageText(message);
    if (!text) continue;
    messages.push({
      role,
      text,
      createdAt: toMillis(message.create_time || message.created_at),
    });
  }
  return messages;
}

function truncateTranscript(text, limit = MAX_CHAT_REFERENCE_CHARS) {
  if (text.length <= limit) return text;
  const marker = "\n\n[中间内容因长度限制已省略]\n\n";
  const headLength = Math.min(8000, Math.floor((limit - marker.length) * 0.25));
  const tailLength = Math.max(0, limit - marker.length - headLength);
  return `${text.slice(0, headLength)}${marker}${text.slice(-tailLength)}`;
}

function normalizeConversation(conversation, index) {
  if (!conversation || typeof conversation !== "object") return null;
  const messages = conversationMessages(conversation);
  if (!messages.length) return null;

  const transcript = messages
    .map((message) => `${message.role === "user" ? "### User" : "### ChatGPT"}\n${message.text}`)
    .join("\n\n");
  const title = String(conversation.title || conversation.name || `未命名对话 ${index + 1}`).trim();
  const id = String(
    conversation.id || conversation.conversation_id || conversation.conversationId || `chat-${index + 1}`
  );
  const updatedAt = toMillis(
    conversation.update_time || conversation.updated_at || messages[messages.length - 1]?.createdAt
  );
  const createdAt = toMillis(conversation.create_time || conversation.created_at || messages[0]?.createdAt);

  return {
    id,
    title,
    createdAt,
    updatedAt,
    messageCount: messages.length,
    preview: messages[0].text.replace(/\s+/g, " ").slice(0, 140),
    content: truncateTranscript(transcript),
  };
}

function conversationCandidates(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return [];
  if (parsed.mapping || Array.isArray(parsed.messages)) return [parsed];
  for (const key of ["conversations", "items", "data"]) {
    if (Array.isArray(parsed[key])) return parsed[key];
  }
  return Object.values(parsed).filter(
    (value) => value && typeof value === "object" && (value.mapping || Array.isArray(value.messages))
  );
}

function normalizeParsedDocuments(documents) {
  const seen = new Set();
  const candidates = documents.flatMap(conversationCandidates);
  const conversations = candidates
    .map(normalizeConversation)
    .filter((conversation) => {
      if (!conversation || seen.has(conversation.id)) return false;
      seen.add(conversation.id);
      return true;
    })
    .sort((left, right) => (right.updatedAt || right.createdAt) - (left.updatedAt || left.createdAt));

  if (!conversations.length) {
    throw new Error("没有在文件中找到可引用的 ChatGPT 对话。");
  }
  return conversations;
}

function findZipEndOfCentralDirectory(buffer) {
  const minimumOffset = Math.max(0, buffer.length - 65557);
  for (let offset = buffer.length - 22; offset >= minimumOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  return -1;
}

function extractConversationJsonDocuments(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const endOffset = findZipEndOfCentralDirectory(buffer);
  if (endOffset < 0) throw new Error("无法读取 ZIP 文件结构。");

  const totalEntries = buffer.readUInt16LE(endOffset + 10);
  let centralOffset = buffer.readUInt32LE(endOffset + 16);
  const exactEntries = [];
  const fallbackEntries = [];

  for (let index = 0; index < totalEntries; index += 1) {
    if (buffer.readUInt32LE(centralOffset) !== 0x02014b50) break;
    const compression = buffer.readUInt16LE(centralOffset + 10);
    const compressedSize = buffer.readUInt32LE(centralOffset + 20);
    const uncompressedSize = buffer.readUInt32LE(centralOffset + 24);
    const nameLength = buffer.readUInt16LE(centralOffset + 28);
    const extraLength = buffer.readUInt16LE(centralOffset + 30);
    const commentLength = buffer.readUInt16LE(centralOffset + 32);
    const localOffset = buffer.readUInt32LE(centralOffset + 42);
    const name = buffer.subarray(centralOffset + 46, centralOffset + 46 + nameLength).toString("utf8");
    const baseName = path.posix.basename(name.replace(/\\/g, "/"));
    const entry = { name, baseName, compression, compressedSize, uncompressedSize, localOffset };
    if (/^conversations(?:[-_]\d+)?\.json$/i.test(baseName)) exactEntries.push(entry);
    else if (/conversation.*\.json$/i.test(baseName)) fallbackEntries.push(entry);
    centralOffset += 46 + nameLength + extraLength + commentLength;
  }

  const entries = exactEntries.length ? exactEntries : fallbackEntries;
  if (!entries.length) throw new Error("ZIP 中没有找到 conversations.json。");

  return entries.map((entry) => {
    if (entry.uncompressedSize > 100 * 1024 * 1024) {
      throw new Error(`${entry.baseName} 过大，无法安全导入。`);
    }
    const localOffset = entry.localOffset;
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`ZIP 中的 ${entry.baseName} 已损坏。`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataOffset, dataOffset + entry.compressedSize);
    let decoded;
    if (entry.compression === 0) decoded = compressed;
    else if (entry.compression === 8) decoded = zlib.inflateRawSync(compressed);
    else throw new Error(`ZIP 使用了不支持的压缩方式：${entry.compression}。`);
    try {
      return JSON.parse(decoded.toString("utf8"));
    } catch (_) {
      throw new Error(`无法解析 ZIP 中的 ${entry.baseName}。`);
    }
  });
}

function parseChatHistoryFile(input, fileName = "ChatGPT 对话") {
  const extension = path.extname(String(fileName || "")).toLowerCase();
  if (extension === ".zip") {
    return normalizeParsedDocuments(extractConversationJsonDocuments(input));
  }

  const sourceText = Buffer.isBuffer(input) || input instanceof Uint8Array || input instanceof ArrayBuffer
    ? Buffer.from(input).toString("utf8").trim()
    : String(input || "").trim();
  if (!sourceText) throw new Error("所选文件是空的。");
  const looksJson = extension === ".json" || sourceText.startsWith("[") || sourceText.startsWith("{");

  if (!looksJson) {
    return [
      {
        id: `text-${fileName}`,
        title: path.basename(fileName, extension) || "ChatGPT 对话",
        createdAt: 0,
        updatedAt: 0,
        messageCount: 0,
        preview: sourceText.replace(/\s+/g, " ").slice(0, 140),
        content: truncateTranscript(sourceText),
      },
    ];
  }

  let parsed;
  try {
    parsed = JSON.parse(sourceText);
  } catch (_) {
    throw new Error("无法解析 JSON。请选择 ChatGPT 导出的 ZIP 或 conversations.json。");
  }
  return normalizeParsedDocuments([parsed]);
}

function parseChatReferenceText(input) {
  const sourceText = String(input || "").trim();
  if (!sourceText) throw new Error("请粘贴 ChatGPT 对话引用。");

  const linkMatch = sourceText.match(
    /\[([^\]]+)\]\(chatgpt-conversation:\/\/([a-zA-Z0-9-]+)\)/
  );
  let payload = null;
  const firstBrace = sourceText.indexOf("{");
  const lastBrace = sourceText.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      payload = JSON.parse(sourceText.slice(firstBrace, lastBrace + 1));
    } catch (_) {
      payload = null;
    }
  }

  const id = String(
    payload?.conversationId || payload?.conversation_id || payload?.id || linkMatch?.[2] || ""
  ).trim();
  const title = String(payload?.title || linkMatch?.[1] || "ChatGPT 对话").trim();
  if (!id) {
    throw new Error("没有找到 chatgpt-conversation:// 对话 ID 或有效的引用 JSON。");
  }

  const rawMessages = Array.isArray(payload?.conversation)
    ? payload.conversation
    : Array.isArray(payload?.messages)
      ? payload.messages
      : [];
  const messages = rawMessages
    .map((message) => {
      const role = message?.role || message?.author?.role;
      const text = partToText(message?.content).trim();
      return role && text ? { role, text } : null;
    })
    .filter((message) => message && (message.role === "user" || message.role === "assistant"));
  const transcript = messages
    .map((message) => `${message.role === "user" ? "### User" : "### ChatGPT"}\n${message.text}`)
    .join("\n\n");

  return {
    id,
    title,
    uri: `chatgpt-conversation://${id}`,
    createdAt: 0,
    updatedAt: Date.now(),
    messageCount: messages.length,
    preview: messages[0]?.text.replace(/\s+/g, " ").slice(0, 140) || "仅包含对话引用链接",
    content: transcript ? truncateTranscript(transcript) : "",
  };
}

module.exports = {
  MAX_CHAT_REFERENCE_CHARS,
  parseChatHistoryFile,
  parseChatReferenceText,
  truncateTranscript,
};
