import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { ConfigError, ConfigSchema, loadConfig, openmenteHome, saveConfig, type Config } from "../config.ts";
import { resolveApiKey, storeApiKey } from "../models/credentials.ts";
import { detectExistingAccess } from "../models/detect.ts";
import { DiscoveryError, listModels } from "../models/discovery.ts";
import { BUILT_IN_PROVIDERS, resolveProvider, type ProviderInfo } from "../models/providers.ts";
import { parseModelRef } from "../models/refs.ts";
import { streamText, type Streamer } from "../models/runtime.ts";
import { readJsonBody, sendJson, HttpError } from "./http.ts";

export interface SetupDeps {
  streamer: Streamer;
  fetch?: typeof fetch;
  home?: string;
  env?: NodeJS.ProcessEnv;
}

const ConnectionSchema = z.strictObject({
  provider: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
  apiKey: z.string().trim().min(1).max(500).optional(),
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
});
type Connection = z.infer<typeof ConnectionSchema>;

const TestSchema = ConnectionSchema.extend({ model: z.string().min(1).max(200) });
const SaveSchema = TestSchema.extend({
  fallbacks: z.array(z.string().refine((s) => parseModelRef(s) !== null)).max(5).optional(),
});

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
    ...(conn.baseUrl ? { [conn.provider]: { ...config.models.providers[conn.provider], baseUrl: conn.baseUrl } } : {}),
  });
  if (!provider) throw new HttpError(400, "unknown_provider", `Unknown provider "${conn.provider}".`);
  return provider;
}

async function keyFor(conn: Connection, provider: ProviderInfo, config: Config, home: string): Promise<string> {
  const key = conn.apiKey ?? (await resolveApiKey(provider, config, home));
  if (!key) throw new HttpError(400, "missing_key", `Enter an API key for ${provider.label}.`);
  return key;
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
      baseUrl: p.baseUrl,
      hasKey: p.kind === "api-key" ? !!(await resolveApiKey(p, config, home)) : true,
    })),
  );
  return {
    configured: !!config.models.primary,
    primary: config.models.primary ?? null,
    fallbacks: config.models.fallbacks,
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
      sendJson(res, 200, { detected: await detectExistingAccess(deps.env ?? process.env, fetchImpl) });
      return true;
    }

    case "POST /api/setup/models": {
      const conn = ConnectionSchema.parse(await readJsonBody(req));
      const { config } = await loadConfigSafe(home);
      const provider = providerFor(conn, config);
      const key = provider.kind === "local" ? undefined : await keyFor(conn, provider, config, home);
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
        const result = await streamText(
          deps.streamer,
          { provider, modelId: body.model, apiKey },
          { systemPrompt: TEST_PROMPT.systemPrompt, messages: [{ role: "user", content: TEST_PROMPT.question, timestamp: Date.now() }] },
          (delta) => send("delta", { text: delta }),
          { maxTokens: 400, signal: abort.signal },
        );
        if (!result.text.trim()) {
          send("error", { message: "The model answered with no text. Try a different model." });
        } else {
          send("done", { ms: Date.now() - started, usage: result.usage ?? null });
        }
      } catch (err) {
        send("error", { message: err instanceof Error ? err.message : String(err) });
      }
      res.end();
      return true;
    }

    case "POST /api/setup/save": {
      const body = SaveSchema.parse(await readJsonBody(req));
      const { config, error } = await loadConfigSafe(home);
      if (error) throw new HttpError(409, "config_invalid", error);
      const builtIn = BUILT_IN_PROVIDERS.find((p) => p.id === body.provider);
      const provider = providerFor(body, config);

      if (body.apiKey) {
        await storeApiKey(provider.id, body.apiKey, home);
        config.auth[provider.id] = { apiKey: { source: "store" } };
      }
      if (body.baseUrl && body.baseUrl !== builtIn?.baseUrl) {
        config.models.providers[provider.id] = { ...config.models.providers[provider.id], baseUrl: body.baseUrl };
      }
      config.models.primary = `${provider.id}/${body.model}`;
      if (body.fallbacks) config.models.fallbacks = body.fallbacks.filter((f) => f !== config.models.primary);

      await saveConfig(config, home);
      sendJson(res, 200, await state(home));
      return true;
    }
  }
  return false;
}
