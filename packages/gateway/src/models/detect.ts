import { BUILT_IN_PROVIDERS, type ProviderInfo } from "./providers.ts";
import { listModels, type ModelOption } from "./discovery.ts";

export interface Detection {
  provider: string;
  /** How we found it, in words a non-developer understands. */
  found: string;
  models?: ModelOption[];
}

/**
 * Onboarding step 1 (mirrors `openclaw onboard`): find AI access the person already has.
 * Never sends env keys anywhere; local servers are only probed on 127.0.0.1.
 */
export async function detectExistingAccess(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  providers: readonly ProviderInfo[] = BUILT_IN_PROVIDERS,
): Promise<Detection[]> {
  const found: Detection[] = [];

  for (const p of providers) {
    if (p.kind === "api-key" && p.envKey && env[p.envKey]) {
      found.push({ provider: p.id, found: `API key found in your environment (${p.envKey})` });
    }
  }

  const local = providers.filter((p) => p.kind === "local");
  const results = await Promise.all(
    local.map(async (p) => {
      try {
        const models = await listModels(p, undefined, fetchImpl);
        return { provider: p.id, found: `${p.label} is running on this computer`, models } satisfies Detection;
      } catch {
        return null;
      }
    }),
  );
  for (const r of results) if (r) found.push(r);
  return found;
}
