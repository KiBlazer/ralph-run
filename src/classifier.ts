export function classifyFailure(exitCode: number, stdout: string, stderr: string): string {
  const text = (stdout + "\n" + stderr).toLowerCase();

  const patterns: [string, string][] = [
    ["429", "HTTP 429 / rate limit"],
    ["rate limit", "rate limit"],
    ["too many requests", "too many requests"],
    ["500", "HTTP 500"],
    ["502", "HTTP 502"],
    ["503", "HTTP 503"],
    ["504", "HTTP 504"],
    ["400", "HTTP 400"],
    ["401", "HTTP 401"],
    ["403", "HTTP 403"],
    ["timeout", "timeout"],
    ["timed out", "timed out"],
    ["connection reset", "connection reset"],
    ["econnreset", "ECONNRESET"],
    ["socket hang up", "socket hang up"],
    ["network", "network error"],
  ];

  for (const [keyword, label] of patterns) {
    if (text.includes(keyword)) {
      return label;
    }
  }

  return `exit_code=${exitCode}`;
}

export function isRoundSuccess(exitCode: number): [boolean, string] {
  if (exitCode !== 0) {
    return [false, `claude exit_code=${exitCode}`];
  }
  return [true, "exit_code=0"];
}
