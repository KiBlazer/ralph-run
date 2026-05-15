export class ConsoleRenderState {
  private statusActive = false;
  private statusName = "";
  private statusStartTs = 0;
  private lastStatusRender = "";
  private lastStatusSecond = -1;

  private inAssistantText = false;
  private lastAssistantFullText = "";
  private currentStreamMessageId: string | null = null;
  private streamedBlockTypesByMessageId = new Map<string, Set<string>>();

  private clearStatusLine(): void {
    if (this.statusActive && this.lastStatusRender) {
      const blank = " ".repeat(this.lastStatusRender.length);
      process.stdout.write("\r" + blank + "\r");
    }
  }

  beginStatus(statusName: string): void {
    if (this.inAssistantText) {
      process.stdout.write("\n");
      this.inAssistantText = false;
    }
    this.statusActive = true;
    this.statusName = statusName;
    this.statusStartTs = Date.now();
    this.lastStatusSecond = -1;
    this.lastStatusRender = "";
  }

  tickStatus(): void {
    if (!this.statusActive) return;
    const sec = Math.floor((Date.now() - this.statusStartTs) / 1000);
    if (sec === this.lastStatusSecond) return;
    this.lastStatusSecond = sec;
    const render = `[status] ${this.statusName} (${sec}s)`;
    const pad = this.lastStatusRender.length > render.length
      ? " ".repeat(this.lastStatusRender.length - render.length)
      : "";
    process.stdout.write("\r" + render + pad);
    this.lastStatusRender = render;
  }

  endStatus(): void {
    if (this.statusActive) {
      process.stdout.write("\n");
      this.statusActive = false;
      this.statusName = "";
      this.statusStartTs = 0;
      this.lastStatusRender = "";
      this.lastStatusSecond = -1;
    }
  }

  printLine(text: string): void {
    if (this.statusActive) this.endStatus();
    if (this.inAssistantText) {
      process.stdout.write("\n");
      this.inAssistantText = false;
    }
    console.log(text);
  }

  private startAssistant(): void {
    if (this.statusActive) this.endStatus();
    if (!this.inAssistantText) {
      process.stdout.write("[assistant] ");
      this.inAssistantText = true;
    }
  }

  appendAssistantText(text: string): void {
    if (!text) return;
    this.startAssistant();
    process.stdout.write(text);
  }

  endAssistant(): void {
    if (this.inAssistantText) {
      process.stdout.write("\n");
      this.inAssistantText = false;
    }
  }

  printAssistantFull(text: string): void {
    text = text.trim();
    if (!text || text === this.lastAssistantFullText) return;
    this.lastAssistantFullText = text;
    this.printLine(`[assistant] ${text}`);
  }

  handleEvent(obj: Record<string, unknown>): void {
    const objType = obj.type as string;

    if (objType === "system") {
      const subtype = obj.subtype as string;
      if (subtype === "init") {
        const model = obj.model as string || "";
        const permission = obj.permissionMode as string || "";
        this.printLine(`[init] model=${model} permission=${permission}`);
      } else if (subtype === "status") {
        const status = obj.status as string;
        if (status) this.beginStatus(status);
      }
      return;
    }

    if (objType === "assistant") {
      const message = obj.message as Record<string, unknown>;
      const messageId = (message?.id as string) || "";
      const streamedTypes = this.streamedBlockTypesByMessageId.get(messageId);
      if (messageId) this.streamedBlockTypesByMessageId.delete(messageId);

      const content = message?.content as Array<Record<string, unknown>>;
      if (Array.isArray(content)) {
        for (const block of content) {
          const blockType = block.type as string;
          if (blockType === "text") {
            if (streamedTypes?.has("text")) continue;
            const text = block.text as string || "";
            this.printAssistantFull(text);
          } else if (blockType === "tool_use") {
            if (streamedTypes?.has("tool_use")) continue;
            const name = block.name as string || "";
            const input = block.input as Record<string, unknown> || {};
            const detail = formatToolDetail(name, input);
            this.printLine(detail ? `[tool] ${name} ${detail}` : `[tool] ${name}`);
          }
        }
      }
      return;
    }

    if (objType === "stream_event") {
      const event = obj.event as Record<string, unknown>;
      const eventType = event?.type as string;

      if (eventType === "message_start") {
        const message = (event?.message as Record<string, unknown>) || {};
        this.currentStreamMessageId = (message?.id as string) || null;
        if (this.currentStreamMessageId) {
          this.streamedBlockTypesByMessageId.set(this.currentStreamMessageId, new Set());
        }
        return;
      }

      if (eventType === "content_block_start") {
        const contentBlock = (event?.content_block as Record<string, unknown>) || {};
        const blockType = contentBlock?.type as string;
        if (this.currentStreamMessageId && (blockType === "text" || blockType === "tool_use")) {
          const types = this.streamedBlockTypesByMessageId.get(this.currentStreamMessageId) || new Set();
          types.add(blockType);
          this.streamedBlockTypesByMessageId.set(this.currentStreamMessageId, types);
        }
        if (blockType === "text") {
          this.startAssistant();
        } else if (blockType === "tool_use") {
          const name = contentBlock?.name as string || "";
          const input = contentBlock?.input as Record<string, unknown> || {};
          const detail = formatToolDetail(name, input);
          this.printLine(detail ? `[tool] ${name} ${detail}` : `[tool] ${name}`);
        }
        return;
      }

      if (eventType === "content_block_delta") {
        const delta = (event?.delta as Record<string, unknown>) || {};
        const deltaType = delta?.type as string;
        if (deltaType === "text_delta") {
          const text = delta?.text as string || "";
          this.appendAssistantText(text);
        }
        return;
      }

      if (eventType === "content_block_stop") {
        this.endAssistant();
        return;
      }

      if (eventType === "message_stop") {
        this.endAssistant();
        this.currentStreamMessageId = null;
        return;
      }
    }
  }
}

function formatToolDetail(name: string, input: Record<string, unknown>): string {
  if (!input || typeof input !== "object") return "";
  const pickers: Record<string, string[]> = {
    Grep: ["pattern", "path"],
    Glob: ["pattern", "path"],
    Read: ["file_path"],
    Edit: ["file_path"],
    Write: ["file_path"],
    Bash: ["command"],
    Agent: ["description"],
  };
  const keys = pickers[name];
  if (!keys) return "";
  const parts: string[] = [];
  for (const k of keys) {
    const v = input[k];
    if (v) {
      let s = String(v).replace(/\n/g, " ").trim();
      if (s.length > 120) s = s.slice(0, 117) + "...";
      parts.push(`${k}=${s}`);
    }
  }
  return parts.join(" | ");
}
