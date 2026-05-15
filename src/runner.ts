import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { ConsoleRenderState } from "./renderer";
import { classifyFailure, isRoundSuccess } from "./classifier";
import { calcBackoffSeconds } from "./backoff";
import { RalphLoopOptions, RunResult, RoundResult } from "./types";
import { getAgent, AgentConfig, AgentType } from "./agents";

function nowStr(): string {
  const d = new Date();
  return d.toISOString().replace(/[-:T]/g, "").slice(0, 15);
}

function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

function safeJsonParse(line: string): Record<string, unknown> | null {
  try {
    const obj = JSON.parse(line);
    return typeof obj === "object" && obj !== null ? obj : null;
  } catch {
    return null;
  }
}

export function runAgentOnce(
  opts: RalphLoopOptions,
  roundNo: number,
  attemptNo: number,
  promptText: string,
  agent: AgentConfig,
  resumeSessionId: string | null,
): Promise<RunResult> {
  const ts = nowStr();
  const attemptDir = path.join(opts.logsDir, `round-${String(roundNo).padStart(3, "0")}`, `attempt-${String(attemptNo).padStart(3, "0")}`);
  ensureDir(attemptDir);

  const stdoutFile = path.join(attemptDir, `stdout-${ts}.log`);
  const stderrFile = path.join(attemptDir, `stderr-${ts}.log`);
  const metaFile = path.join(attemptDir, `meta-${ts}.log`);

  const noSessionPersistence = !opts.sharedContext && !resumeSessionId;
  const args = agent.buildArgs(promptText, opts.permissionMode, noSessionPersistence);

  // Write meta
  fs.writeFileSync(metaFile, [
    `time=${ts}`,
    `round=${roundNo}/${opts.runs}`,
    `attempt=${attemptNo}`,
    `agent=${agent.name}`,
    `session=${resumeSessionId ? `shared(resume=${resumeSessionId})` : (noSessionPersistence ? "isolated" : "shared(new)")}`,
    `project_dir=${opts.projectDir}`,
    `permission_mode=${opts.permissionMode}`,
    `process_timeout_seconds=${opts.processTimeoutSeconds}`,
    `no_output_timeout_seconds=${opts.noOutputTimeoutSeconds}`,
    `command=${agent.name} ${args.map(a => a === promptText ? "[PROMPT]" : a).join(" ")}`,
    "",
  ].join("\n"), "utf-8");

  console.log(`\n========== ROUND ${roundNo}/${opts.runs} | ATTEMPT ${attemptNo} | ${agent.label} ==========`);
  console.log(`cwd: ${opts.projectDir}`);
  console.log(`[prompt] ${promptText.slice(0, 200)}${promptText.length > 200 ? "..." : ""}\n`);

  const proc = spawn(agent.name, args, {
    cwd: opts.projectDir,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const render = new ConsoleRenderState();
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  let capturedSessionId: string | null = null;
  let killedByWrapper = false;

  const outStream = fs.createWriteStream(stdoutFile, { encoding: "utf-8" });
  const errStream = fs.createWriteStream(stderrFile, { encoding: "utf-8" });

  const startTime = Date.now();
  let lastOutputTime = Date.now();
  let lastHeartbeatTime = 0;

  proc.stdout!.on("data", (data: Buffer) => {
    const text = data.toString();
    stdoutChunks.push(text);
    outStream.write(text);
    lastOutputTime = Date.now();

    // Parse each line as JSON
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const obj = safeJsonParse(trimmed);
      if (!obj) continue;

      // Capture session ID from init event (agent-specific)
      if (agent.parseSessionId && !capturedSessionId) {
        capturedSessionId = agent.parseSessionId(obj);
      }
      render.handleEvent(obj);
    }
  });

  proc.stderr!.on("data", (data: Buffer) => {
    const text = data.toString();
    stderrChunks.push(text);
    errStream.write(text);
    lastOutputTime = Date.now();

    const low = text.toLowerCase();
    if (["error", "exception", "timeout", "429", "500", "503", "504", "401", "403"].some(k => low.includes(k))) {
      render.printLine(`[stderr] ${text.trimEnd()}`);
    }
  });

  // Heartbeat and timeout monitoring
  const monitor = setInterval(() => {
    const now = Date.now();
    const elapsed = Math.floor((now - startTime) / 1000);
    const idle = Math.floor((now - lastOutputTime) / 1000);

    render.tickStatus();

    if (opts.heartbeatSeconds > 0 && (now - lastHeartbeatTime) >= opts.heartbeatSeconds * 1000) {
      render.printLine(`[heartbeat] round=${roundNo}/${opts.runs} attempt=${attemptNo} elapsed=${elapsed}s idle=${idle}s`);
      lastHeartbeatTime = now;
    }

    if (opts.processTimeoutSeconds > 0 && elapsed > opts.processTimeoutSeconds) {
      proc.kill("SIGKILL");
      killedByWrapper = true;
      const msg = `[wrapper] process timeout after ${opts.processTimeoutSeconds}s`;
      stderrChunks.push(msg + "\n");
      errStream.write(msg + "\n");
      render.printLine(msg);
    }

    if (opts.noOutputTimeoutSeconds > 0 && idle > opts.noOutputTimeoutSeconds) {
      proc.kill("SIGKILL");
      killedByWrapper = true;
      const msg = `[wrapper] no output timeout after ${opts.noOutputTimeoutSeconds}s`;
      stderrChunks.push(msg + "\n");
      errStream.write(msg + "\n");
      render.printLine(msg);
    }
  }, 200);

  return new Promise<RunResult>((resolve) => {
    proc.on("close", (code) => {
      clearInterval(monitor);
      render.endStatus();
      render.endAssistant();
      outStream.end();
      errStream.end();

      let exitCode = code ?? 1;
      if (killedByWrapper && exitCode === 0) {
        exitCode = 124;
      }

      const stdoutText = stdoutChunks.join("");
      const stderrText = stderrChunks.join("");

      console.log(`\n[attempt] exit_code=${exitCode}`);
      console.log(`[attempt] stdout=${stdoutFile}`);
      console.log(`[attempt] stderr=${stderrFile}`);
      if (capturedSessionId) console.log(`[attempt] session_id=${capturedSessionId}`);

      resolve({
        exitCode,
        stdout: stdoutText,
        stderr: stderrText,
        stdoutFile,
        stderrFile,
        sessionId: capturedSessionId,
      });
    });
  });
}

export async function runOneRound(
  opts: RalphLoopOptions,
  roundNo: number,
  attemptNo: number,
): Promise<RoundResult> {
  const agent = getAgent(opts.agent as AgentType);
  let sessionId: string | null = null;

  const result = await runAgentOnce(opts, roundNo, attemptNo, opts.prompt, agent, sessionId);

  if (result.exitCode !== 0) {
    const failType = classifyFailure(result.exitCode, result.stdout, result.stderr);
    return {
      success: false,
      reason: `round ${roundNo} failed: exit_code=${result.exitCode} (${failType})`,
      attemptsUsed: 1,
    };
  }

  if (opts.sharedContext && result.sessionId) {
    sessionId = result.sessionId;
  }

  const [ok, reason] = isRoundSuccess(result.exitCode);
  return { success: ok, reason, attemptsUsed: 1 };
}
