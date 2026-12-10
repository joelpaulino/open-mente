import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { ConfigError, ConfigSchema, loadConfig, openmenteHome, ROLES, saveConfig, type Config } from "../config.ts";
import { LOCAL_KEY, resolveApiKey, storeApiKey } from "../models/credentials.ts";
import { detectExistingAccess } from "../models/detect.ts";
import { DiscoveryError, listModels } from "../models/discovery.ts";
import { BUILT_IN_PROVIDERS, KEEP_ALIVE, resolveProvider, type ProviderInfo } from "../models/providers.ts";
import { parseModelRef } from "../models/refs.ts";
import { streamText, type Streamer } from "../models/runtime.ts";
import { withUsage } from "../usage/scope.ts";
import { readJsonBody, sendJson, HttpError } from "./http.ts";

export interface SetupDeps {
  streamer: Streamer;
  fetch?: typeof fetch;
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** The models were changed: what was being created with the old ones is cancelled (D107). */
  onModelsChanged?: () => void;
}

const ConnectionSchema = z.strictObject({
  provider: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
  apiKey: z.string().trim().min(1).max(500).optional(),
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
  /** Ollama's keep_alive; empty: none is sent (Ollama's own setting). */
  keepAlive: z
    .string()
    .trim()
    .max(20)
    .refine((v) => v === "" || KEEP_ALIVE.test(v), "Keep the model loaded: a length like 10m or 24h, seconds like 3600, -1 to keep it loaded, or 0.")
    .optional(),
});
type Connection = z.infer<typeof ConnectionSchema>;

const TestSchema = ConnectionSchema.extend({ model: z.string().min(1).max(200) });
const SaveSchema = TestSchema.extend({
  fallbacks: z.array(z.string().refine((s) => parseModelRef(s) !== null)).max(5).optional(),
});

/** Turn raw provider errors into something a non-developer can act on. */
export function friendlyModelError(message: string, providerLabel: string): string {
  if (/\b401\b|authentication_error|invalid (x-)?api[- ]key|incorrect api key/i.test(message)) return `${providerLabel} rejected that API key.`;
  if (/\b403\b|permission_error/i.test(message)) return `That API key isn't allowed to use this model.`;
  if (/\b404\b|not_found_error|model.*not found/i.test(message)) return `${providerLabel} doesn't recognize that model.`;
  if (/credit balance|billing|insufficient_quota/i.test(message)) return `Your ${providerLabel} account is out of credits. Add credits in its billing settings.`;
  if (/\b429\b|rate_limit/i.test(message)) return `${providerLabel} is rate-limiting this key. Wait a minute and try again.`;
  if (/\b529\b|overloaded/i.test(message)) return `${providerLabel} is busy right now. Try again in a moment.`;
  return message;
}

/** Claude subscription tokens: subscription sign-in is deferred until provider terms are reviewed (D13). */
const SUBSCRIPTION_TOKEN = /^sk-ant-oat/;

const RolesSchema = z.strictObject(
  Object.fromEntries(
    ROLES.map((r) => [r, z.string().refine((v) => parseModelRef(v) !== null, 'expected "provider/model"').nullable().optional()]),
  ) as Record<(typeof ROLES)[number], z.ZodOptional<z.ZodNullable<z.ZodString>>>,
);

/** Every chat model the learner can use right now: providers with a key, and local servers that answer. */
async function availableModels(config: Config, home: string, fetchImpl: typeof fetch) {
  const ids = [...new Set([...BUILT_IN_PROVIDERS.map((p) => p.id), ...Object.keys(config.models.providers)])];
  const lists = await Promise.all(
    ids.map(async (id) => {
      const provider = resolveProvider(id, config.models.providers);
      if (!provider) return [];
      const key = await resolveApiKey(provider, config, home);
      if (provider.kind === "api-key" && !key) return [];
      try {
        const models = await listModels(provider, keyToList(provider, key), fetchImpl);
        return models.map((m) => ({ ref: `${provider.id}/${m.id}`, label: m.label, provider: provider.label, recommended: !!m.recommended }));
      } catch {
        return [];
      }
    }),
  );
  return lists.flat();
}

const TEST_PROMPT = {
  systemPrompt: "You are OpenMente, a patient personal tutor. Reply in one or two short sentences.",
  question: "Introduce yourself to a new learner and say you're ready to start.",
};

/** Config load that reports a broken file instead of crashing the setup screen. */
async function loadConfigSafe(home: string): Promise<{ config: Config; error?: string }> {
  try {
    return { config: await loadConfig(home) };
  } catch (err) {
    if (err instanceof ConfigError) return { config: ConfigSchema.parse({}), error: err.message };
    throw err;
  }
}

/** A provider for this request: built-in or custom, with a base URL override if given. */
function providerFor(conn: Connection, config: Config): ProviderInfo {
  const provider = resolveProvider(conn.provider, {
    ...config.models.providers,
    [conn.provider]: {
      ...config.models.providers[conn.provider],
      ...(conn.baseUrl ? { baseUrl: conn.baseUrl } : {}),
      ...(conn.keepAlive !== undefined ? { keepAlive: conn.keepAlive || undefined } : {}),
    },
  });
  if (!provider) throw new HttpError(400, "unknown_provider", `Unknown provider "${conn.provider}".`);
  return provider;
}

async function keyFor(conn: Connection, provider: ProviderInfo, config: Config, home: string): Promise<string> {
  if (conn.apiKey && SUBSCRIPTION_TOKEN.test(conn.apiKey)) {
    throw new HttpError(
      400,
      "subscription_token",
      "That's a Claude subscription token, not an API key. Create an API key in the Claude Console and paste that instead.",
    );
  }
  const key = conn.apiKey ?? (await resolveApiKey(provider, config, home));
  if (!key) throw new HttpError(400, "missing_key", `Enter an API key for ${provider.label}.`);
  return key;
}

/** The key to list a provider's models with: none for a local server, unless it takes one and one is saved. */
function keyToList(provider: ProviderInfo, key: string | undefined): string | undefined {
  if (provider.kind !== "local") return key;
  return provider.keyOptional && key !== LOCAL_KEY ? key : undefined;
}

/**
 * The models, as far as what is being made with them goes (D107): how long Ollama keeps one loaded changes how
 * it's run, not which, so changing it cancels nothing.
 */
function whichModels(models: Config["models"]): string {
  const providers = Object.fromEntries(
    Object.entries(models.providers)
      .map(([id, { keepAlive: _, ...rest }]) => [id, rest] as const)
      .filter(([, rest]) => Object.keys(rest).length),
  );
  return JSON.stringify({ ...models, providers });
}

async function state(home: string) {
  const { config, error } = await loadConfigSafe(home);
  const providers = await Promise.all(
    BUILT_IN_PROVIDERS.map(async (p) => ({
      id: p.id,
      label: p.label,
      kind: p.kind,
      blurb: p.blurb,
      keyUrl: p.keyUrl,
      // The address saved for it (oMLX's port is the person's choice), else its default.
      baseUrl: resolveProvider(p.id, config.models.providers)?.baseUrl ?? p.baseUrl,
      keyOptional: !!p.keyOptional,
      // Offered for Ollama: what's saved, or empty for its own setting.
      ...(p.listing === "ollama" ? { keepAlive: resolveProvider(p.id, config.models.providers)?.keepAlive ?? "" } : {}),
      hasKey: p.kind === "api-key" || p.keyOptional ? !!keyToList(p, await resolveApiKey(p, config, home)) : true,
    })),
  );
  return {
    configured: !!config.models.primary,
    primary: config.models.primary ?? null,
    fallbacks: config.models.fallbacks,
    roles: config.models.roles,
    providers,
    ...(error ? { configError: error } : {}),
  };
}

function discoveryToHttp(err: unknown): never {
  if (err instanceof DiscoveryError) {
    throw new HttpError(err.kind === "auth" ? 401 : 502, err.kind, err.message);
  }
  throw err;
}

/** Handles `/api/setup/*`. Returns false if the route isn't ours. */
export async function handleSetup(
  deps: SetupDeps,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
): Promise<boolean> {
  const home = deps.home ?? openmenteHome();
  const fetchImpl = deps.fetch ?? fetch;
  const route = `${req.method} ${path}`;

  switch (route) {
    case "GET /api/setup/state": {
      sendJson(res, 200, await state(home));
      return true;
    }

    case "GET /api/setup/detect": {
      // Local servers are looked for at the addresses saved for them, not only their defaults.
      const { config } = await loadConfigSafe(home);
      const providers = BUILT_IN_PROVIDERS.map((p) => resolveProvider(p.id, config.models.providers) ?? p);
      sendJson(res, 200, { detected: await detectExistingAccess(deps.env ?? process.env, fetchImpl, providers) });
      return true;
    }

    case "POST /api/setup/models": {
      const conn = ConnectionSchema.parse(await readJsonBody(req));
      const { config } = await loadConfigSafe(home);
      const provider = providerFor(conn, config);
      const key = provider.kind === "local" && !provider.keyOptional ? undefined : keyToList(provider, await keyFor(conn, provider, config, home));
      const models = await listModels(provider, key, fetchImpl).catch(discoveryToHttp);
      sendJson(res, 200, { models });
      return true;
    }

    case "POST /api/setup/test": {
      // Onboarding step 3: verify with a real completion. Streams Server-Sent Events.
      const body = TestSchema.parse(await readJsonBody(req));
      const { config } = await loadConfigSafe(home);
      const provider = providerFor(body, config);
      const apiKey = await keyFor(body, provider, config, home);

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      const started = Date.now();
      try {
        const result = await withUsage({ purpose: "test" }, () => streamText(
          deps.streamer,
          { provider, modelId: body.model, apiKey },
          { systemPrompt: TEST_PROMPT.systemPrompt, messages: [{ role: "user", content: TEST_PROMPT.question, timestamp: Date.now() }] },
          (delta) => send("delta", { text: delta }),
          // Room for thinking: current Claude models always reason before the visible reply.
          { maxTokens: 4096, signal: abort.signal, onThinking: () => send("thinking", {}) },
        ));
        if (!result.text.trim()) {
          send("error", {
            message:
              result.stopReason === "length"
                ? "The model used its whole budget thinking and never answered. Try again, or pick a different model."
                : "The model answered with no text. Try a different model.",
          });
        } else {
          send("done", { ms: Date.now() - started, usage: result.usage ?? null });
        }
      } catch (err) {
        send("error", { message: friendlyModelError(err instanceof Error ? err.message : String(err), provider.label) });
      }
      res.end();
      return true;
    }

    case "GET /api/setup/roles": {
      const { config } = await loadConfigSafe(home);
      sendJson(res, 200, { primary: config.models.primary ?? null, roles: config.models.roles, available: await availableModels(config, home, fetchImpl) });
      return true;
    }

    case "PUT /api/setup/roles": {
      // Which model does which job (DESIGN §6). Unset roles use the primary model.
      const body = RolesSchema.parse(await readJsonBody(req));
      const { config, error } = await loadConfigSafe(home);
      if (error) throw new HttpError(409, "config_invalid", error);
      for (const role of ROLES) {
        const ref = body[role];
        if (ref === undefined) continue;
        if (ref === null || ref === config.models.primary) {
          delete config.models.roles[role];
          continue;
        }
        const parsed = parseModelRef(ref)!;
        const provider = resolveProvider(parsed.provider, config.models.providers);
        if (!provider) throw new HttpError(400, "unknown_provider", `Unknown provider "${parsed.provider}".`);
        if (provider.kind === "api-key" && !(await resolveApiKey(provider, config, home))) {
          throw new HttpError(400, "missing_key", `Connect ${provider.label} before using it for a role.`);
        }
        config.models.roles[role] = ref;
      }
      const before = JSON.stringify((await loadConfigSafe(home)).config.models);
      await saveConfig(config, home);
      if (JSON.stringify(config.models) !== before) deps.onModelsChanged?.();
      sendJson(res, 200, await state(home));
      return true;
    }

    case "POST /api/setup/save": {
      const body = SaveSchema.parse(await readJsonBody(req));
      const { config, error } = await loadConfigSafe(home);
      if (error) throw new HttpError(409, "config_invalid", error);
      const builtIn = BUILT_IN_PROVIDERS.find((p) => p.id === body.provider);
      const provider = providerFor(body, config);

      if (body.apiKey) {
        await keyFor(body, provider, config, home); // rejects subscription tokens
        await storeApiKey(provider.id, body.apiKey, home);
        config.auth[provider.id] = { apiKey: { source: "store" } };
      }
      if (body.baseUrl && body.baseUrl !== builtIn?.baseUrl) {
        config.models.providers[provider.id] = { ...config.models.providers[provider.id], baseUrl: body.baseUrl };
      } else if (body.baseUrl && config.models.providers[provider.id]?.baseUrl) {
        // Back to its default address: forget the one saved before.
        const { baseUrl: _, ...rest } = config.models.providers[provider.id]!;
        config.models.providers[provider.id] = rest;
      }
      if (body.keepAlive !== undefined && builtIn?.listing === "ollama") {
        const { keepAlive: _, ...rest } = config.models.providers[provider.id] ?? {};
        if (body.keepAlive) config.models.providers[provider.id] = { ...rest, keepAlive: body.keepAlive };
        else if (Object.keys(rest).length) config.models.providers[provider.id] = rest;
        else delete config.models.providers[provider.id];
      }
      config.models.primary = `${provider.id}/${body.model}`;
      if (body.fallbacks) config.models.fallbacks = body.fallbacks.filter((f) => f !== config.models.primary);

      const before = whichModels((await loadConfigSafe(home)).config.models);
      await saveConfig(config, home);
      if (whichModels(config.models) !== before) deps.onModelsChanged?.();
      sendJson(res, 200, await state(home));
      return true;
    }
  }
  return false;
}
