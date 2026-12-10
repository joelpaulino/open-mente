import { readFile } from "node:fs/promises";
import { credentialsPath, openmenteHome, writePrivateJson, type Config, type SecretRef } from "../config.ts";
import type { ProviderInfo } from "./providers.ts";

/**
 * Local credential store: `~/.openmente/credentials.json`, mode 0600.
 * TODO(post-M1): move to the OS keychain (macOS Keychain / Windows Credential Manager / libsecret).
 */
interface CredentialFile {
  version: 1;
  apiKeys: Record<string, string>;
}

async function readStore(home: string): Promise<CredentialFile> {
  try {
    const parsed = JSON.parse(await readFile(credentialsPath(home), "utf8")) as Partial<CredentialFile>;
    return { version: 1, apiKeys: parsed.apiKeys ?? {} };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, apiKeys: {} };
    throw err;
  }
}

export async function storeApiKey(provider: string, apiKey: string, home = openmenteHome()): Promise<void> {
  const store = await readStore(home);
  store.apiKeys[provider] = apiKey;
  await writePrivateJson(credentialsPath(home), store);
}

async function resolveSecret(ref: SecretRef, provider: string, home: string): Promise<string | undefined> {
  if (ref.source === "env") return process.env[ref.id] || undefined;
  return (await readStore(home)).apiKeys[provider];
}

/** The placeholder key a local server gets when it has none of its own. */
export const LOCAL_KEY = "local";

/**
 * The API key for a provider: explicit `auth.<provider>.apiKey` ref first, then the provider's
 * conventional env var. Local providers need none (adapters still want a non-empty string).
 */
export async function resolveApiKey(
  provider: ProviderInfo,
  config: Config,
  home = openmenteHome(),
): Promise<string | undefined> {
  const ref = config.auth[provider.id]?.apiKey;
  if (ref) {
    const value = await resolveSecret(ref, provider.id, home);
    if (value) return value;
  }
  if (provider.envKey && process.env[provider.envKey]) return process.env[provider.envKey];
  if (provider.kind === "local") return LOCAL_KEY;
  return undefined;
}
