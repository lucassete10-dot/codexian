const {
  FuzzySuggestModal,
  ItemView,
  MarkdownRenderer,
  Modal,
  Notice,
  setIcon,
} = require("obsidian");
const { parseChatReferenceText } = require("./chatgpt-import");

const VIEW_TYPE = "codexian-view";

function createElement(parent, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  parent.appendChild(element);
  return element;
}

function iconButton(parent, icon, label, className) {
  const button = createElement(parent, "button", className);
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.title = label;
  setIcon(button, icon);
  return button;
}

function makeInteractive(element, handler) {
  element.setAttribute("role", "button");
  element.tabIndex = 0;
  element.addEventListener("click", (event) => void handler(event));
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    void handler(event);
  });
  return element;
}

function formatEffort(value) {
  const labels = {
    minimal: "Minimal",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "XHigh",
    max: "Max",
    ultra: "Ultra",
  };
  return labels[value] || value || "Medium";
}

function formatTime(timestamp) {
  if (!timestamp) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 1000) return "";
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

function toChatAttachment(reference) {
  return {
    type: "chatgpt",
    id: reference.id,
    name: `ChatGPT · ${reference.title}`,
    title: reference.title,
    uri: reference.uri || `chatgpt-conversation://${reference.id}`,
    content: reference.content || "",
    messageCount: reference.messageCount || 0,
    updatedAt: reference.updatedAt || 0,
  };
}

class ClaudianStyleView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.busy = false;
    this.attachments =
      typeof plugin.getChatReferenceDraft === "function"
        ? plugin.getChatReferenceDraft(plugin.activeConversationId).map(toChatAttachment)
        : [];
    this.chatHistoryLibrary = Array.isArray(plugin.chatReferences) ? plugin.chatReferences.slice() : [];
    this.openPopoverEl = null;
    this.outsideClickHandler = null;
    this.renderQueued = false;
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return "Codexian";
  }

  getIcon() {
    return "codexian-logo";
  }

  async onOpen() {
    this.buildLayout();
    await this.refresh();
    void this.plugin.discoverModels();
  }

  async onClose() {
    this.closePopover();
  }

  buildLayout() {
    const container = this.contentEl || this.containerEl.children[1];
    container.textContent = "";
    container.classList.remove("vaultmate-view");
    container.classList.add("claudian-container", "codexian-container");
    container.dataset.provider = "codex";
    this.rootEl = container;

    const header = createElement(container, "div", "claudian-header");
    const title = createElement(header, "div", "claudian-title");
    const logo = createElement(title, "span", "claudian-logo codexian-logo");
    setIcon(logo, "codexian-logo");
    createElement(title, "h4", "claudian-title-text", "Codexian");

    this.messagesWrapperEl = createElement(container, "div", "claudian-messages-wrapper");
    this.messagesEl = createElement(
      this.messagesWrapperEl,
      "div",
      "claudian-messages claudian-messages-focusable"
    );
    this.messagesEl.tabIndex = 0;

    this.navigationEl = createElement(this.messagesWrapperEl, "div", "claudian-nav-sidebar visible");
    for (const [icon, label, action, extraClass] of [
      ["chevrons-up", "回到顶部", "top", "claudian-nav-btn-top"],
      ["chevron-up", "上一条回答", "prev", ""],
      ["chevron-down", "下一条回答", "next", ""],
      ["chevrons-down", "回到底部", "bottom", "claudian-nav-btn-bottom"],
    ]) {
      const button = iconButton(
        this.navigationEl,
        icon,
        label,
        `claudian-nav-btn ${extraClass}`.trim()
      );
      button.addEventListener("click", () => this.navigateMessages(action));
    }

    this.inputFooterEl = createElement(container, "div", "claudian-input-footer");
    const navRow = createElement(
      this.inputFooterEl,
      "div",
      "claudian-input-nav-row claudian-view-input-nav-row"
    );
    const navContent = createElement(navRow, "div", "claudian-input-nav-content");
    const navActions = createElement(navContent, "div", "claudian-input-nav-actions");

    const newTabButton = iconButton(
      navActions,
      "square-plus",
      "新建对话",
      "claudian-input-nav-btn claudian-new-tab-btn"
    );
    newTabButton.addEventListener("click", () => void this.startNewConversation());
    const newConversationButton = iconButton(
      navActions,
      "square-pen",
      "新建对话",
      "claudian-input-nav-btn"
    );
    newConversationButton.addEventListener("click", () => void this.startNewConversation());
    this.historyButton = iconButton(
      navActions,
      "history",
      "聊天历史",
      "claudian-input-nav-btn"
    );
    this.historyButton.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleHistory(this.historyButton);
    });

    const inputComposer = createElement(this.inputFooterEl, "div", "claudian-input-composer");
    const inputContainer = createElement(inputComposer, "div", "claudian-input-container");
    this.inputWrapperEl = createElement(inputContainer, "div", "claudian-input-wrapper");
    this.chatReferenceTrayEl = createElement(
      this.inputWrapperEl,
      "div",
      "codexian-chat-reference-tray"
    );
    this.chatReferenceTrayEl.hidden = true;
    this.inputEl = createElement(this.inputWrapperEl, "textarea", "claudian-input");
    this.inputEl.rows = 3;
    this.inputEl.dir = "auto";
    this.inputEl.placeholder = "How can i help you today?";
    this.inputEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!this.busy) void this.send();
      }
    });
    this.inputEl.addEventListener("input", () => this.updateInputState());

    this.toolbarEl = createElement(this.inputWrapperEl, "div", "claudian-input-toolbar");
    this.toolbarLeftEl = createElement(this.toolbarEl, "div", "codexian-toolbar-left");

    const modelSelector = createElement(this.toolbarLeftEl, "div", "claudian-model-selector");
    this.modelButton = createElement(modelSelector, "button", "claudian-model-btn");
    this.modelButton.type = "button";
    this.modelLabelEl = createElement(this.modelButton, "span", "claudian-model-label");
    this.modelButton.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openModelMenu(this.modelButton);
    });

    const effortSelector = createElement(
      this.toolbarLeftEl,
      "div",
      "claudian-thinking-selector"
    );
    createElement(effortSelector, "span", "claudian-thinking-label-text", "Effort:");
    const effortGears = createElement(effortSelector, "div", "claudian-thinking-gears");
    this.effortButton = createElement(effortGears, "button", "claudian-thinking-current");
    this.effortButton.type = "button";
    this.effortButton.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openEffortMenu(this.effortButton);
    });

    this.usageMeterEl = createElement(this.toolbarLeftEl, "div", "codexian-usage-meter");
    this.usageRingEl = createElement(this.usageMeterEl, "span", "codexian-usage-ring");
    this.usageTextEl = createElement(this.usageMeterEl, "span", "codexian-usage-text", "0%");

    this.attachButton = iconButton(
      this.toolbarLeftEl,
      "folder-open",
      "附加 vault 文件",
      "codexian-attach-btn"
    );
    this.attachButton.addEventListener("click", () => this.openFilePicker());

    this.chatReferenceButton = iconButton(
      this.toolbarLeftEl,
      "messages-square",
      "引用 ChatGPT 聊天记录",
      "codexian-attach-btn codexian-chat-ref-btn"
    );
    this.chatReferenceButton.addEventListener("click", () => this.openChatHistoryPicker());

    this.yoloControlEl = createElement(
      this.toolbarEl,
      "button",
      "claudian-permission-toggle codexian-yolo-control"
    );
    this.yoloControlEl.type = "button";
    createElement(this.yoloControlEl, "span", "claudian-permission-label", "YOLO");
    this.yoloSwitchEl = createElement(this.yoloControlEl, "span", "claudian-toggle-switch");
    this.yoloControlEl.addEventListener("click", () => void this.toggleYolo());

    this.sendButton = iconButton(
      this.toolbarEl,
      "arrow-up",
      "发送",
      "codexian-send-button"
    );
    this.sendButton.addEventListener("click", () => {
      if (this.busy) this.stop();
      else void this.send();
    });
    this.updateInputState();
  }

  async startNewConversation() {
    this.attachments = [];
    await this.plugin.newConversation();
    this.updateAttachmentState();
    this.inputEl.focus();
  }

  closePopover() {
    if (this.openPopoverEl) this.openPopoverEl.remove();
    this.openPopoverEl = null;
    if (this.outsideClickHandler) {
      document.removeEventListener("click", this.outsideClickHandler, true);
    }
    this.outsideClickHandler = null;
  }

  showPopover(anchor, className, build, align = "left") {
    this.closePopover();
    const popover = createElement(this.rootEl, "div", `codexian-popover ${className}`);
    build(popover);
    const rootRect = this.rootEl.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    popover.style.bottom = `${Math.max(48, rootRect.bottom - anchorRect.top + 2)}px`;
    if (align === "right") {
      popover.style.right = `${Math.max(8, rootRect.right - anchorRect.right)}px`;
    } else {
      const desiredLeft = Math.max(8, anchorRect.left - rootRect.left);
      const maxLeft = Math.max(8, rootRect.width - popover.offsetWidth - 8);
      popover.style.left = `${Math.min(desiredLeft, maxLeft)}px`;
    }
    this.openPopoverEl = popover;
    window.setTimeout(() => {
      this.outsideClickHandler = (event) => {
        if (!popover.contains(event.target) && event.target !== anchor) this.closePopover();
      };
      document.addEventListener("click", this.outsideClickHandler, true);
    }, 0);
  }

  toggleHistory(anchor) {
    if (this.openPopoverEl?.classList.contains("codexian-history-menu")) {
      this.closePopover();
      return;
    }
    this.showPopover(
      anchor,
      "codexian-history-menu",
      (menu) => {
        createElement(menu, "div", "codexian-history-header", "历史对话");
        const list = createElement(menu, "div", "codexian-history-list");
        for (const conversation of this.plugin.conversations) {
          const row = createElement(
            list,
            "div",
            `codexian-history-item${
              conversation.id === this.plugin.activeConversationId ? " is-active" : ""
            }`
          );
          const itemIcon = createElement(row, "span", "codexian-history-icon");
          setIcon(itemIcon, "message-square");
          const main = createElement(row, "div", "codexian-history-main");
          createElement(main, "span", "codexian-history-title", conversation.title);
          createElement(main, "span", "codexian-history-time", formatTime(conversation.updatedAt));
          makeInteractive(main, async () => {
            this.closePopover();
            this.attachments = [];
            await this.plugin.switchConversation(conversation.id);
            this.restoreChatReferenceDraft();
          });
          const actions = createElement(row, "div", "codexian-history-actions");
          const rename = iconButton(actions, "pencil", "重命名", "codexian-history-action");
          rename.addEventListener("click", () => {
            new RenameModal(this.app, conversation.title, (title) => {
              void this.plugin.renameConversation(conversation.id, title);
            }).open();
          });
          const remove = iconButton(actions, "trash-2", "删除", "codexian-history-action");
          remove.addEventListener("click", () => {
            new ConfirmModal(
              this.app,
              "删除这段对话？",
              "聊天记录会从 Codexian 中移除，此操作无法撤销。",
              "删除",
              () => void this.plugin.deleteConversation(conversation.id)
            ).open();
          });
        }
      },
      "right"
    );
  }

  openModelMenu(anchor) {
    const conversation = this.plugin.getActiveConversation();
    const options = [
      { slug: "", name: "CLI 默认", efforts: [] },
      ...this.plugin.modelCatalog,
    ];
    this.showPopover(anchor, "codexian-model-menu", (menu) => {
      for (const model of options) {
        const option = createElement(
          menu,
          "div",
          `claudian-model-option codexian-option${
            model.slug === conversation.model ? " selected" : ""
          }`,
          model.name
        );
        makeInteractive(option, async () => {
          conversation.model = model.slug;
          const supported = (model.efforts || []).map((effort) => effort.value);
          if (supported.length && !supported.includes(conversation.effort)) {
            conversation.effort = model.defaultEffort || supported[0];
          }
          conversation.updatedAt = Date.now();
          await this.plugin.saveState();
          this.closePopover();
          this.updateToolbar();
        });
      }
    });
  }

  openEffortMenu(anchor) {
    const conversation = this.plugin.getActiveConversation();
    const model = this.plugin.modelCatalog.find((item) => item.slug === conversation.model);
    const values = model?.efforts?.length
      ? model.efforts.map((effort) => effort.value)
      : ["low", "medium", "high", "xhigh"];
    this.showPopover(anchor, "codexian-effort-menu", (menu) => {
      for (const value of values) {
        const option = createElement(
          menu,
          "div",
          `claudian-thinking-gear codexian-option${
            value === conversation.effort ? " selected" : ""
          }`,
          formatEffort(value)
        );
        makeInteractive(option, async () => {
          conversation.effort = value;
          conversation.updatedAt = Date.now();
          await this.plugin.saveState();
          this.closePopover();
          this.updateToolbar();
        });
      }
    });
  }

  async toggleYolo() {
    const conversation = this.plugin.getActiveConversation();
    if (conversation.permissionMode === "yolo") {
      conversation.permissionMode = "workspace-write";
      conversation.updatedAt = Date.now();
      await this.plugin.saveState();
      this.updateToolbar();
      return;
    }
    new ConfirmModal(
      this.app,
      "开启 YOLO 模式？",
      "这会关闭 Codex 的审批和沙箱限制，并允许访问当前 vault 之外的文件。",
      "开启 YOLO",
      async () => {
        conversation.permissionMode = "yolo";
        conversation.updatedAt = Date.now();
        await this.plugin.saveState();
        this.updateToolbar();
      }
    ).open();
  }

  openFilePicker() {
    new VaultFileSuggestModal(this.app, (file) => {
      if (!this.attachments.some((attachment) => attachment.path === file.path)) {
        this.attachments.push({ type: "vault", path: file.path, name: file.name });
        this.updateAttachmentState();
      }
    }).open();
  }

  openChatHistoryPicker(forcePaste = false) {
    this.chatHistoryLibrary = Array.isArray(this.plugin.chatReferences)
      ? this.plugin.chatReferences.slice()
      : [];
    if (!forcePaste && this.chatHistoryLibrary.length) {
      this.openChatHistoryLibrary();
      return;
    }
    new ChatReferencePasteModal(this.app, (value) => void this.addChatReferenceFromText(value)).open();
  }

  async addChatReferenceFromText(value) {
    try {
      const parsed = parseChatReferenceText(value);
      const reference = await this.plugin.upsertChatReference(parsed);
      this.chatHistoryLibrary = this.plugin.chatReferences.slice();
      this.toggleChatReference(reference);
      if (!reference.content) {
        new Notice("已添加对话链接，但其中没有聊天正文；如需完整记忆，请粘贴包含 conversation 的引用 JSON。");
      }
    } catch (error) {
      const detail = error && error.message ? error.message : String(error);
      new Notice(`无法添加 ChatGPT 对话引用：${detail}`);
    }
  }

  openChatHistoryLibrary() {
    const selectedKeys = new Set(
      this.attachments
        .filter((attachment) => attachment.type === "chatgpt")
        .map((attachment) => attachment.id)
    );
    new ChatHistorySuggestModal(
      this.app,
      this.chatHistoryLibrary,
      selectedKeys,
      (conversation) => this.toggleChatReference(conversation),
      () => this.openChatHistoryPicker(true)
    ).open();
  }

  restoreChatReferenceDraft() {
    const conversation = this.plugin.getActiveConversation();
    const references =
      typeof this.plugin.getChatReferenceDraft === "function"
        ? this.plugin.getChatReferenceDraft(conversation.id)
        : [];
    this.attachments = references.map(toChatAttachment);
    this.updateAttachmentState();
  }

  persistChatReferenceDraft() {
    if (typeof this.plugin.setChatReferenceDraft !== "function") return;
    const conversation = this.plugin.getActiveConversation();
    const ids = this.attachments
      .filter((attachment) => attachment.type === "chatgpt")
      .map((attachment) => attachment.id);
    void this.plugin.setChatReferenceDraft(conversation.id, ids);
  }

  toggleChatReference(conversation) {
    const existing = this.attachments.findIndex(
      (attachment) => attachment.type === "chatgpt" && attachment.id === conversation.id
    );
    if (existing >= 0) {
      this.attachments.splice(existing, 1);
      new Notice(`已取消引用：${conversation.title}`);
    } else {
      this.attachments.push(toChatAttachment(conversation));
      new Notice(`已引用 ChatGPT 对话：${conversation.title}`);
    }
    this.updateAttachmentState();
    this.persistChatReferenceDraft();
  }

  renderChatReferenceTray() {
    if (!this.chatReferenceTrayEl) return;
    this.chatReferenceTrayEl.textContent = "";
    const references = this.attachments.filter((attachment) => attachment.type === "chatgpt");
    for (const reference of references) {
      const chip = createElement(
        this.chatReferenceTrayEl,
        "div",
        "codexian-chat-reference-chip"
      );
      chip.title = reference.uri || reference.title;
      const logo = createElement(chip, "span", "codexian-chat-reference-icon");
      setIcon(logo, "codexian-logo");
      createElement(chip, "span", "codexian-chat-reference-title", reference.title);
      const remove = iconButton(
        chip,
        "x",
        `取消引用 ${reference.title}`,
        "codexian-chat-reference-remove"
      );
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        this.attachments = this.attachments.filter(
          (attachment) => attachment.type !== "chatgpt" || attachment.id !== reference.id
        );
        this.updateAttachmentState();
        this.persistChatReferenceDraft();
      });
    }
    this.chatReferenceTrayEl.hidden = !references.length;
  }

  updateAttachmentState() {
    if (!this.attachButton) return;
    const fileCount = this.attachments.filter((attachment) => attachment.type !== "chatgpt").length;
    const chatCount = this.attachments.filter((attachment) => attachment.type === "chatgpt").length;
    this.attachButton.classList.toggle("has-attachments", fileCount > 0);
    this.attachButton.dataset.count = fileCount ? String(fileCount) : "";
    this.attachButton.title = fileCount ? `已附加 ${fileCount} 个文件` : "附加 vault 文件";
    if (this.chatReferenceButton) {
      this.chatReferenceButton.classList.toggle("has-attachments", chatCount > 0);
      this.chatReferenceButton.dataset.count = chatCount ? String(chatCount) : "";
      this.chatReferenceButton.title = chatCount
        ? `已引用 ${chatCount} 段 ChatGPT 对话；单击可继续选择或取消`
        : "引用 ChatGPT 聊天记录";
    }
    this.renderChatReferenceTray();
  }

  updateToolbar() {
    const conversation = this.plugin.getActiveConversation();
    if (conversation.permissionMode !== "yolo") conversation.permissionMode = "workspace-write";
    const model = this.plugin.modelCatalog.find((item) => item.slug === conversation.model);
    this.modelLabelEl.textContent = model?.name || conversation.model || "CLI 默认";
    this.effortButton.textContent = formatEffort(conversation.effort);

    const usage = [...conversation.messages].reverse().find((message) => message.usage)?.usage;
    const inputTokens = Number(usage?.input_tokens || usage?.inputTokens || 0);
    const contextWindow = Number(model?.contextWindow || 0);
    const percent = contextWindow > 0 ? Math.min(100, Math.round((inputTokens / contextWindow) * 100)) : 0;
    this.usageRingEl.style.setProperty("--codexian-usage", `${percent * 3.6}deg`);
    this.usageTextEl.textContent = `${percent}%`;
    this.usageMeterEl.title = usage ? JSON.stringify(usage, null, 2) : "Context usage";

    const yolo = conversation.permissionMode === "yolo";
    this.yoloSwitchEl.classList.toggle("active", yolo);
    this.yoloControlEl.classList.toggle("is-active", yolo);
    this.updateAttachmentState();
    this.updateInputState();
  }

  updateInputState() {
    if (!this.inputEl || !this.sendButton) return;
    const hasInput = Boolean(this.inputEl.value.trim());
    this.inputWrapperEl.classList.toggle("has-input", hasInput);
    this.inputWrapperEl.classList.toggle("is-streaming", this.busy);
    this.sendButton.hidden = !hasInput && !this.busy;
  }

  setBusy(busy) {
    this.busy = busy;
    this.sendButton.textContent = "";
    setIcon(this.sendButton, busy ? "square" : "arrow-up");
    this.sendButton.title = busy ? "停止" : "发送";
    this.modelButton.disabled = busy;
    this.effortButton.disabled = busy;
    this.yoloControlEl.disabled = busy;
    this.updateInputState();
  }

  async renderMarkdown(text, target) {
    try {
      await MarkdownRenderer.render(
        this.app,
        text,
        target,
        this.app.workspace.getActiveFile()?.path || "",
        this
      );
    } catch (_) {
      target.textContent = text;
    }
  }

  queueRender() {
    if (this.renderQueued) return;
    this.renderQueued = true;
    window.setTimeout(async () => {
      this.renderQueued = false;
      await this.renderMessages(false);
    }, 80);
  }

  renderUserActions(row, message) {
    const actions = createElement(row, "div", "claudian-user-msg-actions");
    const copy = iconButton(actions, "copy", "复制", "codexian-message-action");
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(message.content || "");
      new Notice("已复制");
    });
    const edit = iconButton(actions, "pencil", "编辑后重发", "codexian-message-action");
    edit.addEventListener("click", () => {
      this.inputEl.value = message.content || "";
      this.updateInputState();
      this.inputEl.focus();
    });
  }

  async renderThought(parent, message) {
    const thoughts = Array.isArray(message.thinking) ? message.thinking.filter(Boolean) : [];
    if (thoughts.length) {
      const details = createElement(parent, "details", "claudian-thinking-block");
      details.open = Boolean(message.isStreaming);
      const summary = createElement(details, "summary", "claudian-thinking-header");
      createElement(summary, "span", "claudian-thinking-label", "Thought");
      const content = createElement(details, "div", "claudian-thinking-content");
      for (const thought of thoughts) {
        const block = createElement(content, "div", "codexian-thinking-entry");
        await this.renderMarkdown(thought, block);
      }
      return;
    }
    const block = createElement(parent, "div", "claudian-thinking-block codexian-static-thought");
    const header = createElement(block, "div", "claudian-thinking-header");
    createElement(header, "span", "claudian-thinking-label", "Thought");
  }

  renderTool(parent, activity) {
    const details = createElement(
      parent,
      "details",
      `claudian-tool-call codexian-tool-${activity.status || "completed"}`
    );
    const header = createElement(details, "summary", "claudian-tool-header");
    const icon = createElement(header, "span", "claudian-tool-icon");
    setIcon(icon, activity.status === "in_progress" ? "loader-circle" : activity.icon || "wrench");
    createElement(header, "span", "claudian-tool-name", activity.label || "Tool");
    const status = createElement(
      header,
      "span",
      `claudian-tool-status status-${
        activity.status === "failed"
          ? "error"
          : activity.status === "in_progress"
            ? "running"
            : "completed"
      }`
    );
    setIcon(
      status,
      activity.status === "failed"
        ? "x"
        : activity.status === "in_progress"
          ? "loader-circle"
          : "check"
    );
    if (activity.detail) {
      const content = createElement(details, "div", "claudian-tool-content");
      createElement(content, "pre", "codexian-tool-detail", activity.detail);
    }
  }

  async renderAssistantMessage(row, message) {
    const content = createElement(row, "div", "claudian-message-content");
    await this.renderThought(content, message);

    if (message.content) {
      const textBlock = createElement(content, "div", "claudian-text-block");
      await this.renderMarkdown(message.content, textBlock);
      const copy = iconButton(textBlock, "copy", "复制", "claudian-text-copy-btn");
      copy.addEventListener("click", async () => {
        await navigator.clipboard.writeText(message.content || "");
        new Notice("已复制");
      });
    }

    if (Array.isArray(message.activities)) {
      for (const activity of message.activities) this.renderTool(content, activity);
    }

    if (message.status && message.isStreaming) {
      const status = createElement(content, "div", "claudian-thinking");
      createElement(status, "span", "", message.status);
    }

    if (!message.isStreaming && message.durationMs) {
      const footer = createElement(content, "div", "claudian-response-footer");
      createElement(footer, "span", "claudian-baked-duration", formatDuration(message.durationMs));
    }
  }

  async renderMessages(scrollToBottom = true) {
    const conversation = this.plugin.getActiveConversation();
    const previousTop = this.messagesEl.scrollTop;
    const wasNearBottom =
      this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight < 80;
    this.messagesEl.textContent = "";

    for (let index = 0; index < conversation.messages.length; index += 1) {
      const message = conversation.messages[index];
      const row = createElement(
        this.messagesEl,
        "article",
        `claudian-message claudian-message-${message.role}`
      );
      row.dataset.messageIndex = String(index);
      if (message.role === "user") {
        const content = createElement(row, "div", "claudian-message-content");
        content.textContent = message.content || "";
        this.renderUserActions(row, message);
      } else {
        await this.renderAssistantMessage(row, message);
      }
    }

    if (scrollToBottom || wasNearBottom) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    else this.messagesEl.scrollTop = previousTop;
  }

  navigateMessages(action) {
    if (action === "top") {
      this.messagesEl.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    if (action === "bottom") {
      this.messagesEl.scrollTo({ top: this.messagesEl.scrollHeight, behavior: "smooth" });
      return;
    }
    const messages = [...this.messagesEl.querySelectorAll(".claudian-message-assistant")];
    const top = this.messagesEl.getBoundingClientRect().top;
    const positions = messages.map((element) => ({
      element,
      offset: element.getBoundingClientRect().top - top,
    }));
    const target =
      action === "prev"
        ? [...positions].reverse().find((item) => item.offset < -8)
        : positions.find((item) => item.offset > 8);
    if (target) target.element.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async refresh() {
    if (!this.messagesEl) return;
    this.updateToolbar();
    await this.renderMessages();
  }

  handleRunEvent(message, event) {
    if (event.kind === "status") message.status = event.text;
    if (event.kind === "thinking" && !message.thinking.includes(event.text)) {
      message.thinking.push(event.text);
    }
    if (event.kind === "answer") message.content = event.text;
    if (event.kind === "usage") message.usage = event.usage;
    if (event.kind === "activity") {
      const index = message.activities.findIndex((activity) => activity.id === event.activity.id);
      if (index >= 0) message.activities[index] = event.activity;
      else message.activities.push(event.activity);
    }
    this.queueRender();
  }

  async send() {
    const text = this.inputEl.value.trim();
    if (!text || this.busy) return;
    const conversation = this.plugin.getActiveConversation();
    const sentAttachments = this.attachments.slice();
    const displayedAttachments = sentAttachments.map((attachment) => {
      const { content, ...metadata } = attachment;
      return metadata;
    });
    this.inputEl.value = "";
    this.attachments = [];
    this.updateAttachmentState();
    this.updateInputState();
    if (typeof this.plugin.setChatReferenceDraft === "function") {
      await this.plugin.setChatReferenceDraft(conversation.id, []);
    }

    this.plugin.addMessage(conversation, {
      role: "user",
      content: text,
      attachments: displayedAttachments,
    });
    const responseMessage = this.plugin.addMessage(conversation, {
      role: "assistant",
      content: "",
      thinking: [],
      activities: [],
      status: "正在读取上下文…",
      isStreaming: true,
    });
    await this.renderMessages();
    this.setBusy(true);

    try {
      const result = await this.plugin.ask(
        conversation,
        text,
        sentAttachments,
        (event) => this.handleRunEvent(responseMessage, event)
      );
      responseMessage.content = result.text;
      responseMessage.usage = result.usage;
      responseMessage.durationMs = result.durationMs;
    } catch (error) {
      const detail = error && error.message ? error.message : String(error);
      responseMessage.content = detail === "本次回答已停止。" ? "已停止本次回答。" : `⚠️ ${detail}`;
    } finally {
      responseMessage.isStreaming = false;
      responseMessage.status = "";
      conversation.updatedAt = Date.now();
      this.setBusy(false);
      await this.plugin.saveState();
      this.updateToolbar();
      await this.renderMessages();
      this.inputEl.focus();
    }
  }

  stop() {
    this.plugin.stopRun();
  }
}

class ChatHistorySuggestModal extends FuzzySuggestModal {
  constructor(app, conversations, selectedKeys, onChoose, onPasteAnother) {
    super(app);
    this.conversations = conversations;
    this.selectedKeys = selectedKeys;
    this.onChoose = onChoose;
    this.onPasteAnother = onPasteAnother;
    this.importItem = { isImportAction: true, title: "粘贴新的 ChatGPT 对话引用…" };
    this.setPlaceholder("搜索并选择要引用的 ChatGPT 对话…");
  }

  getItems() {
    return [this.importItem, ...this.conversations];
  }

  getItemText(conversation) {
    if (conversation.isImportAction) return conversation.title;
    const selected = this.selectedKeys.has(conversation.id) ? "✓ " : "";
    const date = conversation.updatedAt ? formatTime(conversation.updatedAt) : "";
    const count = conversation.messageCount ? `${conversation.messageCount} 条消息` : "文本记录";
    return `${selected}${conversation.title}${date ? ` · ${date}` : ""} · ${count}`;
  }

  onChooseItem(conversation) {
    if (conversation.isImportAction) this.onPasteAnother();
    else this.onChoose(conversation);
  }
}

class ChatReferencePasteModal extends Modal {
  constructor(app, onSubmit) {
    super(app);
    this.onSubmit = onSubmit;
  }

  onOpen() {
    this.contentEl.createEl("h3", { text: "添加 ChatGPT 对话引用" });
    this.contentEl.createEl("p", {
      text: "粘贴 [标题](chatgpt-conversation://对话ID)，或粘贴包含 conversation 字段的完整引用 JSON。只有完整引用包含可供 Codexian 使用的聊天正文。",
      cls: "codexian-chat-reference-help",
    });
    const input = this.contentEl.createEl("textarea", {
      cls: "codexian-chat-reference-paste-input",
      attr: { rows: "10" },
    });
    input.placeholder =
      "例如：[产品探索记录](chatgpt-conversation://00000000-0000-0000-0000-000000000000)\n\n也可以直接粘贴 Referenced ChatGPT conversation 的完整 JSON。";
    const actions = this.contentEl.createDiv({ cls: "codexian-modal-actions" });
    const paste = actions.createEl("button", { text: "从剪贴板粘贴" });
    const cancel = actions.createEl("button", { text: "取消" });
    const add = actions.createEl("button", { text: "添加引用", cls: "mod-cta" });

    paste.addEventListener("click", async () => {
      try {
        input.value = await navigator.clipboard.readText();
        input.focus();
      } catch (_) {
        new Notice("无法读取剪贴板，请在输入框中手动粘贴。");
      }
    });
    cancel.addEventListener("click", () => this.close());
    const submit = () => {
      const value = input.value.trim();
      if (!value) {
        new Notice("请先粘贴 ChatGPT 对话引用。");
        return;
      }
      this.onSubmit(value);
      this.close();
    };
    add.addEventListener("click", submit);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) submit();
    });
    window.setTimeout(() => input.focus(), 0);
  }

  onClose() {
    this.contentEl.empty();
  }
}

class VaultFileSuggestModal extends FuzzySuggestModal {
  constructor(app, onChoose) {
    super(app);
    this.onChoose = onChoose;
    this.setPlaceholder("选择要附加的 vault 文件…");
  }

  getItems() {
    return this.app.vault.getFiles();
  }

  getItemText(file) {
    return file.path;
  }

  onChooseItem(file) {
    this.onChoose(file);
  }
}

class RenameModal extends Modal {
  constructor(app, currentTitle, onSubmit) {
    super(app);
    this.currentTitle = currentTitle;
    this.onSubmit = onSubmit;
  }

  onOpen() {
    this.contentEl.createEl("h3", { text: "重命名对话" });
    const input = this.contentEl.createEl("input");
    input.type = "text";
    input.value = this.currentTitle;
    input.addClass("codexian-modal-input");
    const actions = this.contentEl.createDiv({ cls: "codexian-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消" });
    const save = actions.createEl("button", { text: "保存", cls: "mod-cta" });
    cancel.addEventListener("click", () => this.close());
    const submit = () => {
      const value = input.value.trim();
      if (!value) return;
      this.onSubmit(value);
      this.close();
    };
    save.addEventListener("click", submit);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") submit();
    });
    window.setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  }

  onClose() {
    this.contentEl.empty();
  }
}

class ConfirmModal extends Modal {
  constructor(app, title, description, confirmLabel, onConfirm) {
    super(app);
    this.modalTitle = title;
    this.description = description;
    this.confirmLabel = confirmLabel;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    this.contentEl.createEl("h3", { text: this.modalTitle });
    this.contentEl.createEl("p", { text: this.description });
    const actions = this.contentEl.createDiv({ cls: "codexian-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消" });
    const confirm = actions.createEl("button", {
      text: this.confirmLabel,
      cls: "mod-warning",
    });
    cancel.addEventListener("click", () => this.close());
    confirm.addEventListener("click", () => {
      this.onConfirm();
      this.close();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

module.exports = ClaudianStyleView;
