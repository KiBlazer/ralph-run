import { Command } from "commander";
import * as fs from "fs";
import * as path from "path";
import { runOneRound } from "./runner";
import { calcBackoffSeconds } from "./backoff";
import { RalphLoopOptions } from "./types";
import { AGENTS, AgentType } from "./agents";

const program = new Command();

const packageJsonPath = path.join(__dirname, "..", "package.json");
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8"));

program
  .name("ralph-run")
  .description("Unattended iterative AI agent execution loop")
  .version(packageJson.version)
  .option("--prompt <text>", "Prompt text to send to agent")
  .option("--prompt-file <path>", "Read prompt from file")
  .option("--agent <name>", `Agent to use: ${Object.keys(AGENTS).join(", ")}`, "claude")
  .option("--runs <n>", "Number of successful runs to achieve", "1")
  .option("--project-dir <path>", "Working directory", ".")
  .option("--logs-dir <path>", "Logs directory (default: ./logs-ralph-<timestamp>)")
  .option("--permission-mode <mode>", "Permission mode (bypassPermissions, acceptEdits, yolo)", "bypassPermissions")
  .option("--shared-context", "Enable session resumption across attempts", false)
  .option("--retry-base <seconds>", "Base seconds for exponential backoff", "120")
  .option("--retry-cap <seconds>", "Max seconds for exponential backoff", "3600")
  .option("--process-timeout <seconds>", "Total process timeout (0=disabled)", "21600")
  .option("--no-output-timeout <seconds>", "No-output idle timeout (0=disabled)", "10800")
  .option("--heartbeat <seconds>", "Heartbeat interval (0=disabled)", "30")
  .option("--countdown <seconds>", "Countdown between rounds", "10")
  .option("--max-attempts <n>", "Max attempts per round (0=unlimited)", "0")
  .action(async (opts) => {
    // Validate prompt source
    if (!opts.prompt && !opts.promptFile) {
      console.error("Error: either --prompt or --prompt-file must be specified");
      process.exit(1);
    }

    // Validate agent
    const agentType = opts.agent as AgentType;
    if (!AGENTS[agentType]) {
      console.error(`Error: unknown agent "${agentType}". Available: ${Object.keys(AGENTS).join(", ")}`);
      process.exit(1);
    }

    // Resolve prompt
    let prompt = opts.prompt || "";
    if (opts.promptFile) {
      const filePath = path.resolve(opts.promptFile);
      if (!fs.existsSync(filePath)) {
        console.error(`Error: prompt file not found: ${filePath}`);
        process.exit(1);
      }
      prompt = fs.readFileSync(filePath, "utf-8");
    }

    // Resolve logs dir (default to hidden .ralph/logs/ to avoid clutter)
    const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
    const logsDir = opts.logsDir
      ? path.resolve(opts.logsDir)
      : path.resolve(`.ralph/logs/${ts}`);
    fs.mkdirSync(logsDir, { recursive: true });

    const ralphOpts: RalphLoopOptions = {
      prompt,
      runs: parseInt(opts.runs, 10),
      projectDir: path.resolve(opts.projectDir),
      logsDir,
      agent: agentType,
      permissionMode: opts.permissionMode,
      sharedContext: opts.sharedContext,
      retryBaseSeconds: parseFloat(opts.retryBase),
      retryCapSeconds: parseFloat(opts.retryCap),
      processTimeoutSeconds: parseInt(opts.processTimeout, 10),
      noOutputTimeoutSeconds: parseInt(opts.noOutputTimeout, 10),
      heartbeatSeconds: parseInt(opts.heartbeat, 10),
      countdownSeconds: parseInt(opts.countdown, 10),
      maxAttemptsPerRound: parseInt(opts.maxAttempts, 10),
    };

    console.log(`\n@kiblazer/ralph-run`);
    console.log(`  agent=${AGENTS[agentType].label}`);
    console.log(`  runs=${ralphOpts.runs} project=${ralphOpts.projectDir}`);
    console.log(`  logs=${ralphOpts.logsDir}`);
    console.log(`  permission=${ralphOpts.permissionMode} shared=${ralphOpts.sharedContext}`);
    console.log(`  timeout: process=${ralphOpts.processTimeoutSeconds}s no-output=${ralphOpts.noOutputTimeoutSeconds}s`);
    console.log(`  retry: base=${ralphOpts.retryBaseSeconds}s cap=${ralphOpts.retryCapSeconds}s`);
    console.log();

    let successCount = 0;
    let totalAttempts = 0;

    while (successCount < ralphOpts.runs) {
      const roundNo = successCount + 1;
      let attemptNo = 0;

      // Countdown
      await countdown(ralphOpts.countdownSeconds, roundNo, ralphOpts.runs);

      while (true) {
        attemptNo++;
        const result = await runOneRound(ralphOpts, roundNo, attemptNo);
        totalAttempts += result.attemptsUsed;

        if (result.success) {
          successCount++;
          console.log(`\n[OK] round ${roundNo}/${ralphOpts.runs} finished: ${result.reason}`);
          console.log(`[OK] accumulated successes = ${successCount}/${ralphOpts.runs}`);
          break;
        }

        console.log(`\n[RETRY] round ${roundNo}/${ralphOpts.runs} failed: ${result.reason}`);

        if (ralphOpts.maxAttemptsPerRound > 0 && attemptNo >= ralphOpts.maxAttemptsPerRound) {
          console.log(`[STOP] round ${roundNo} reached max attempts: ${ralphOpts.maxAttemptsPerRound}`);
          process.exit(2);
        }

        const sleepSeconds = calcBackoffSeconds(attemptNo, ralphOpts.retryBaseSeconds, ralphOpts.retryCapSeconds);
        console.log(`[RETRY] sleep ${sleepSeconds.toFixed(1)}s then retry same round...`);
        await sleep(sleepSeconds * 1000);
      }
    }

    console.log(`\n========== SUMMARY ==========`);
    console.log(`project_dir=${ralphOpts.projectDir}`);
    console.log(`required_successes=${ralphOpts.runs}`);
    console.log(`actual_successes=${successCount}`);
    console.log(`total_attempts=${totalAttempts}`);
    console.log(`logs=${ralphOpts.logsDir}`);
  });

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function countdown(seconds: number, roundNo: number, totalRuns: number): Promise<void> {
  const barWidth = 30;
  const spinnerFrames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
  for (let remaining = seconds; remaining > 0; remaining--) {
    const pct = (seconds - remaining) / seconds;
    const filled = Math.floor(barWidth * pct);
    const bar = "█".repeat(filled) + "░".repeat(barWidth - filled);
    const mins = Math.floor(remaining / 60);
    const secs = remaining % 60;
    const spinner = spinnerFrames[(seconds - remaining) % spinnerFrames.length];
    const line = `\r  ${spinner} ROUND ${roundNo}/${totalRuns} ready in ${mins}:${String(secs).padStart(2, "0")}  [${bar}] ${Math.floor(pct * 100)}% `;
    process.stdout.write(line);
    await sleep(1000);
  }
  const bar = "█".repeat(barWidth);
  process.stdout.write(`\r  ROUND ${roundNo}/${totalRuns} ready in 0:00  [${bar}] 100%   \n`);
}

program.parse();
