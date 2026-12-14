import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  providerHealthResultSchema,
  withoutBridgeRuntimeEnv,
} from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";
import type { AcpAgentDefinition } from "./agents.js";

function bundledCommand(id: string) {
  const binary =
    id === "acp-agy" ? "bb-agy" : id === "acp-cursor-sdk" ? "bb-cursor" : null;
  if (!binary) return;
  const bin = dirname(process.execPath);
  const command = join(bin, binary);
  if (existsSync(join(bin, "../enhanced/versions.json")) && existsSync(command))
    return command;
}

function loginCommand(id: string, command: string) {
  return id === "acp-agy"
    ? "agy login"
    : "'" + command.replaceAll("'", "'\\''") + "' login";
}

export async function bundledAgents(
  bb: BbPluginApi,
): Promise<AcpAgentDefinition[]> {
  const agy = bundledCommand("acp-agy");
  const cursor = bundledCommand("acp-cursor-sdk");
  if (!agy && !cursor) return [];
  try {
    const { plugins } = await bb.sdk.plugins.list();
    if (
      !plugins.some((plugin) => plugin.id === "provider-acp" && !plugin.enabled)
    )
      return [];
  } catch (error) {
    bb.log.warn("Could not check built-in ACP status: " + String(error));
    return [];
  }
  const agents: AcpAgentDefinition[] = [];
  if (agy)
    agents.push({
      id: "acp-agy",
      displayName: "Antigravity (AGY)",
      icon: "Zap",
      signInCommand: loginCommand("acp-agy", agy),
      installUrl: "https://antigravity.google/docs/cli",
      visibility: "installed",
      fork: "checkpoint",
      providerUsage: true,
      dialect: "agy",
      permissionModes: ["full"],
      reasoningLevels: ["medium"],
      supportsServiceTier: false,
      launch: {
        displayName: "Antigravity (AGY)",
        command: agy,
        args: [],
        env: {},
        nativeSkillRoots: { user: [".gemini/config/skills"], project: [] },
      },
    });
  if (cursor)
    agents.push({
      id: "acp-cursor-sdk",
      displayName: "Cursor SDK",
      icon: "Toolbox",
      signInCommand: loginCommand("acp-cursor-sdk", cursor),
      installUrl: "https://cursor.com/docs/sdk/typescript",
      visibility: "installed",
      fork: "checkpoint",
      permissionModes: ["accept-edits"],
      supportsServiceTier: false,
      launch: {
        displayName: "Cursor SDK",
        command: cursor,
        args: [],
        env: {},
        nativeSkillRoots: {
          user: [".cursor/skills"],
          project: [".cursor/skills"],
        },
      },
    });
  return agents;
}

export function withBundledAgents(
  configured: AcpAgentDefinition[],
  bundled: readonly AcpAgentDefinition[],
  preferBundledAgy: boolean,
) {
  const agents = new Map(configured.map((agent) => [agent.id, agent]));
  for (const agent of bundled) {
    const custom = agents.get(agent.id);
    if (!custom) agents.set(agent.id, agent);
    else if (agent.id === "acp-agy" && preferBundledAgy) {
      agents.set(agent.id, {
        ...agent,
        displayName: custom.displayName,
        icon: custom.icon ?? agent.icon,
        iconTint: custom.iconTint,
        launch: {
          ...agent.launch,
          displayName: custom.displayName,
          ...(custom.launch.cwd === undefined
            ? {}
            : { cwd: custom.launch.cwd }),
          env: custom.launch.env,
          nativeSkillRoots:
            custom.launch.nativeSkillRoots ?? agent.launch.nativeSkillRoots,
        },
      });
    }
  }
  return [...agents.values()];
}

const statusSchema = z.object({
  status: z.enum(["ready", "unauthenticated", "unknown", "not_installed"]),
  statusMessage: z.string().nullable().default(null),
  installedVersion: z.string().nullable().default(null),
});

export function bundledHealth(
  id: string,
  command: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  if (command !== bundledCommand(id)) return;
  return promisify(execFile)(command, ["status"], {
    timeout: 25000,
    signal,
    env: withoutBridgeRuntimeEnv({ ...process.env, ...env }),
  }).then(({ stdout }) =>
    providerHealthResultSchema.parse({
      supported: true,
      health: {
        ...statusSchema.parse(JSON.parse(stdout)),
        accountEmail: null,
        planLabel: null,
        minimumSupportedVersion: null,
        canInstall: false,
        canUpdate: false,
        loginCommand: loginCommand(id, command),
      },
    }),
  );
}
