import type { ProviderInfo } from "./providers.ts";

export interface ModelOption {
  id: string;
  label: string;
}

export class DiscoveryError extends Error {
  readonly kind: "auth" | "unreachable" | "bad_response";
  constructor(kind: "auth" | "unreachable" | "bad_response", message: string) {
    super(message);
    this.kind = kind;
  }
}

type Fetch = typeof fetch;

/** Model ids that can't hold a tutoring conversation (embeddings, speech, images, moderation). */
const NON_CHAT = /embed|tts|whisper|dall-e|moderation|transcribe|audio|realtime|image|search-preview/i;

const TIMEOUT_MS = 8000;

async function getJson(fetchImpl: Fetch, url: string, headers: Record<string, string>, label: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new DiscoveryError("unreachable", `Couldn't reach ${label}. Check your connection${label.includes("on this computer") ? " and that it's running" : ""}.`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new DiscoveryError("auth", `${label} rejected that API key.`);
  }
  if (!res.ok) throw new DiscoveryError("bad_response", `${label} returned HTTP ${res.status}.`);
  try {
    return await res.json();
  } catch {
    throw new DiscoveryError("bad_response", `${label} returned something that isn't JSON.`);
  }
}

function arrayAt(value: unknown, key: string): Record<string, unknown>[] {
  const arr = (value as Record<string, unknown> | null)?.[key];
  return Array.isArray(arr) ? (arr.filter((x) => x && typeof x === "object") as Record<string, unknown>[]) : [];
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function originOf(baseUrl: string): string {
  return new URL(baseUrl).origin;
}

/** Ask the provider which models this key can use. Live lists beat a hard-coded catalog that goes stale. */
export async function listModels(
  provider: ProviderInfo,
  apiKey: string | undefined,
  fetchImpl: Fetch = fetch,
): Promise<ModelOption[]> {
  const label = provider.kind === "local" ? `${provider.label} on this computer` : provider.label;
  const base = provider.baseUrl.replace(/\/+$/, "");
  let models: ModelOption[];

  switch (provider.listing) {
    case "anthropic": {
      const body = await getJson(
        fetchImpl,
        `${base}/v1/models?limit=100`,
        { "x-api-key": apiKey ?? "", "anthropic-version": "2023-06-01" },
        label,
      );
      models = arrayAt(body, "data").flatMap((m) => {
        const id = str(m.id);
        return id ? [{ id, label: str(m.display_name) ?? id }] : [];
      });
      break;
    }
    case "google": {
      const body = await getJson(
        fetchImpl,
        `${base}/models?pageSize=200&key=${encodeURIComponent(apiKey ?? "")}`,
        {},
        label,
      );
      models = arrayAt(body, "models").flatMap((m) => {
        const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        const name = str(m.name);
        if (!name || !methods.includes("generateContent")) return [];
        const id = name.replace(/^models\//, "");
        return [{ id, label: str(m.displayName) ?? id }];
      });
      break;
    }
    case "ollama": {
      const body = await getJson(fetchImpl, `${originOf(base)}/api/tags`, {}, label);
      models = arrayAt(body, "models").flatMap((m) => {
        const id = str(m.name) ?? str(m.model);
        return id ? [{ id, label: id }] : [];
      });
      break;
    }
    case "openai": {
      const headers: Record<string, string> = apiKey && provider.kind !== "local" ? { authorization: `Bearer ${apiKey}` } : {};
      const body = await getJson(fetchImpl, `${base}/models`, headers, label);
      models = arrayAt(body, "data").flatMap((m) => {
        const id = str(m.id);
        return id ? [{ id, label: str(m.name) ?? id }] : [];
      });
      break;
    }
  }

  return models
    .filter((m) => !NON_CHAT.test(m.id))
    .sort((a, b) => a.label.localeCompare(b.label));
}
