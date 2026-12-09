import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import {
  providerUsageResultSchema,
  withoutBridgeRuntimeEnv,
  type ProviderUsageResult,
} from "@get-bb/plugin-sdk/provider-bridge";

export function usageError(message: string): ProviderUsageResult {
  return {
    supported: true,
    usage: { status: "error", message, planLabel: null, accountEmail: null },
  };
}
export interface QueryOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  cwd?: string;
  env?: Record<string, string>;
}

const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function normalizeAgyMetricLabel(metric: string): string | null {
  const normalized = metric.toLowerCase();
  if (normalized === "weekly limit remaining") return "Weekly limit";
  if (
    normalized === "five hour limit remaining" ||
    normalized === "5-hour limit remaining"
  )
    return "5-hour limit";
  if (normalized === "daily limit remaining") return "Daily limit";
  return null;
}

function parseStrictIsoReset(value: string): string | null {
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return null;
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  )
    return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

export function normalizeAgyUsage(raw: string): ProviderUsageResult {
  const text = stripVTControlCharacters(raw).replace(/^[\r\n]+|[\r\n]+$/g, "");
  if (/not logged in|not logged into|please log in/i.test(text))
    return { supported: true, usage: { status: "unauthenticated" } };
  if (/(?:token|session).{0,30}expired/i.test(text))
    return { supported: true, usage: { status: "expired" } };
  const windows = [];
  let seenQuotaRow = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || !line.includes("\t")) continue;
    seenQuotaRow = true;
    const cols = line.split("\t").map((value) => value.trim());
    const [group, metric, remaining, reset] = cols;
    const windowLabel = metric ? normalizeAgyMetricLabel(metric) : null;
    const isDisabled = remaining?.toLowerCase() === "disabled";
    if (
      cols.length !== 4 ||
      !group ||
      !windowLabel ||
      !remaining ||
      (isDisabled
        ? reset !== ""
        : !/^\d+(?:\.\d+)?%$/.test(remaining) ||
          (reset !== "" && !ISO_TIMESTAMP_RE.test(reset)))
    ) {
      return usageError(
        "AGY returned an unrecognized /usage format; no quota estimate was made.",
      );
    }
    if (isDisabled) continue;
    const percent = Number(remaining.slice(0, -1));
    const resetsAt = reset === "" ? null : parseStrictIsoReset(reset);
    if (percent > 100 || (reset !== "" && resetsAt === null)) {
      return usageError(
        "AGY returned invalid quota values or a reset timestamp.",
      );
    }
    // AGY 返回剩余百分比，BB 的进度条需要已用百分比。
    windows.push({
      label: `${group}: ${windowLabel}`,
      usedPercent: Number((100 - percent).toFixed(10)),
      resetsAt,
    });
  }
  if (!seenQuotaRow)
    return usageError(
      "AGY returned an unrecognized /usage format; no quota estimate was made.",
    );
  if (!windows.length)
    return usageError("AGY reported no active quota windows.");
  return {
    supported: true,
    usage: { status: "ok", accountEmail: null, planLabel: null, windows },
  };
}

export async function readAgyUsage(
  command: string,
  options: QueryOptions = {},
): Promise<ProviderUsageResult> {
  return runQuery(command, ["--print", "/usage"], options, (child, finish) => {
    let output = "";
    child.stdin.end();
    child.stdout.on("data", (chunk) => {
      if (output.length <= 128 * 1024) output += chunk.toString();
      if (output.length > 128 * 1024)
        finish(usageError("AGY usage output exceeded the size limit."));
    });
    // 启动日志可能在认证完成前声称未登录，不能据此覆盖最终额度结果。
    child.stderr.resume();
    return () =>
      child.exitCode === 0
        ? normalizeAgyUsage(output)
        : usageError("AGY account limits command failed; check the CLI login.");
  });
}

function spawnQuery(command: string, args: string[], options: QueryOptions) {
  return spawn(command, args, {
    cwd: options.cwd ?? homedir(),
    env: withoutBridgeRuntimeEnv({ ...process.env, ...options.env }),
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
}

type QueryChild = ReturnType<typeof spawnQuery>;
type SetupQuery = (
  child: QueryChild,
  finish: (result: ProviderUsageResult) => void,
) => () => ProviderUsageResult;

async function runQuery(
  command: string,
  args: string[],
  options: QueryOptions,
  setup: SetupQuery,
): Promise<ProviderUsageResult> {
  if (options.signal?.aborted)
    return usageError("Account limits query cancelled.");
  return new Promise((resolve) => {
    const child = spawnQuery(command, args, options);
    let result: ProviderUsageResult | undefined;
    let closed = false;
    let stopping: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && child.pid)
          process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        /* 子进程可能已在信号到达前退出。 */
      }
    };
    const finish = (next: ProviderUsageResult) => {
      if (result || closed) return;
      result = next;
      child.stdin.end();
      // 先让命令正常结束，超时再清理其进程组。
      stopping = setTimeout(() => {
        kill("SIGTERM");
        stopping = setTimeout(() => kill("SIGKILL"), 1000);
      }, 1000);
    };
    const timer = setTimeout(
      () => finish(usageError("Account limits query timed out.")),
      options.timeoutMs ?? 20000,
    );
    const abort = () => finish(usageError("Account limits query cancelled."));
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stdin.on("error", () =>
      finish(usageError("Account limits process closed its input.")),
    );
    child.on("error", (error) =>
      finish(
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? { supported: true, usage: { status: "not_installed" } }
          : usageError("Could not start account limits query."),
      ),
    );
    const onExit = setup(child, finish);
    child.on("close", () => {
      closed = true;
      clearTimeout(timer);
      clearTimeout(stopping);
      options.signal?.removeEventListener("abort", abort);
      resolve(providerUsageResultSchema.parse(result ?? onExit()));
    });
  });
}
