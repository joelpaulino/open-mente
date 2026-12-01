/** A model reference: `provider/model`, split on the first `/` (OpenClaw convention). */
export interface ModelRef {
  provider: string;
  model: string;
}

const PROVIDER_ID = /^[a-z0-9][a-z0-9_-]*$/;

export function parseModelRef(ref: string): ModelRef | null {
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) return null;
  const provider = ref.slice(0, slash);
  const model = ref.slice(slash + 1);
  if (!PROVIDER_ID.test(provider) || model.trim() !== model) return null;
  return { provider, model };
}

export function formatModelRef(ref: ModelRef): string {
  return `${ref.provider}/${ref.model}`;
}
