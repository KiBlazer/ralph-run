export type AgentType = "claude" | "codex" | "opencode";

export interface AgentConfig {
  name: AgentType;
  label: string;
  buildArgs: (prompt: string, permissionMode: string, noSessionPersistence: boolean) => string[];
  parseSessionId?: (obj: Record<string, unknown>) => string | null;
}

export const AGENTS: Record<AgentType, AgentConfig> = {
  claude: {
    name: "claude",
    label: "Claude Code",
    buildArgs: (prompt, permissionMode, noSessionPersistence) => {
      const args = ["-p", prompt, "--permission-mode", permissionMode];
      if (noSessionPersistence) args.push("--no-session-persistence");
      args.push("--output-format", "stream-json", "--verbose", "--include-partial-messages");
      return args;
    },
    parseSessionId: (obj) => {
      if (obj.type === "system" && obj.subtype === "init") {
        return (obj.sessionId as string) || (obj.session_id as string) || null;
      }
      return null;
    },
  },
  codex: {
    name: "codex",
    label: "OpenAI Codex CLI",
    buildArgs: (prompt, permissionMode) => {
      const args = ["exec", prompt, "--json"];
      // Map permission modes
      if (permissionMode === "bypassPermissions" || permissionMode === "yolo") {
        args.push("--yolo");
      } else if (permissionMode === "acceptEdits") {
        args.push("-a", "never", "-s", "workspace-write");
      } else {
        args.push("-a", "never");
      }
      return args;
    },
  },
  opencode: {
    name: "opencode",
    label: "OpenCode",
    buildArgs: (prompt) => {
      return ["-p", prompt, "-f", "json", "-q"];
    },
  },
};

export function getAgent(type: AgentType): AgentConfig {
  const agent = AGENTS[type];
  if (!agent) {
    throw new Error(`Unknown agent: ${type}. Available: ${Object.keys(AGENTS).join(", ")}`);
  }
  return agent;
}
