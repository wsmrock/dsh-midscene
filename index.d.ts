/**
 * Type declarations for dsh-midscene.
 *
 * The plugin's runtime is plain ESM (`index.js`); these declarations describe the
 * exported surface that other plugins, tests, and IDEs consume.
 */

/** Plugin display name registered with the DSH bundle manifest. */
export declare const name: "midscene";

/** Services this plugin requires from the host. */
export declare const inject: readonly ["tools"];

/** Absolute path to the bundled runner entry (`runner/bridge.mjs`). */
export declare const DEFAULT_RUNNER_PATH: string;

/** Absolute path to this plugin's package root. */
export declare const PLUGIN_ROOT: string;

/** Normalized 16-hex tool-call id used across `ui_*` results. */
export type ToolCallId = string;

/** A step recorded in `_tmp/midscene_run/<runId>/actions.jsonl`. */
export interface ActionRecord {
  /** Host tool call id. */
  id: ToolCallId;
  /** Monotonic per-run sequence number (reused only if the child is relaunched). */
  seq: number;
  /** Monotonic per-screenshot counter. */
  shotSeq?: number;
  tool: string;
  ok: boolean;
  durationMs: number;
  screenshot?: string;
  error?: { class: string; message: string };
}

/** Wrapper every tool returns; failures never throw. */
export interface ToolResult<T = unknown> {
  ok: boolean;
  runId: string;
  durationMs: number;
  summary: string;
  screenshot?: string;
  reportPath?: string;
  error?: { class: string; message: string };
  data?: T;
}

/** One tool definition accepted by `ctx.tools.register`. */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: unknown;
  execute: (args: Record<string, unknown>, exec?: unknown) => Promise<ToolResult>;
}

/** A JSON-RPC-ish command sent to the runner child process over stdio. */
export interface BridgeCommand {
  id: ToolCallId;
  cmd: string;
  args?: Record<string, unknown>;
}

/** Host-side child-process bridge used by every `ui_*` tool. */
export declare class RunnerBridge {
  constructor(options: { runnerPath?: string; workspace: string; envFile?: string });
  /** Spawn the runner child process when it is not running. */
  ensureChild(): void;
  /**
   * Bind the bridge to a workspace. Throws `E_WORKSPACE_MISMATCH` when the child
   * has already started with another workspace.
   */
  useWorkspace(workspace: string): void;
  /** Send one command and resolve with its result (rejects on failure/timeout). */
  call<T = unknown>(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  /** Reject every in-flight call and terminate the child. */
  stop(): void;
}

/** Build the 20 `ui_*` tool definitions (empty when `disabled` is on). */
export declare function buildUiTools(
  bridge: RunnerBridge,
  config: Record<string, unknown>,
  runnerInfo?: () => { path: string; source: 'default' | 'config'; check: { ok: boolean; code: string | null; message: string } },
): ToolDefinition[];

/** Build the 2 `exec_*` tool definitions. */
export declare function buildExecTools(config: Record<string, unknown>, workspace: string): ToolDefinition[];

/**
 * Return an `E_BLOCKED_URL` message for a non-http(s) or red-line URL, else `undefined`.
 */
export declare function blockedUrlReason(url: string, patterns: readonly string[]): string | undefined;

/** Resolve the session's working directory (falls back to `process.cwd()`). */
export declare function sessionWorkspace(session: unknown): string;

/** Cordis entry point. */
export declare function apply(ctx: unknown, config?: Record<string, unknown>): void;
