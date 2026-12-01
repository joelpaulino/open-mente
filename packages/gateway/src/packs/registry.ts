import { mathPack } from "./math/pack.ts";
import { programmingPack } from "./programming/pack.ts";
import { sciencePack } from "./science/pack.ts";
import type { BaseItem, Pack } from "./types.ts";

/** Packs with verified practice. Other packs (history, writing, visual-art, general) get lessons and checks. */
const PACKS: Record<string, Pack<BaseItem>> = {
  math: mathPack as unknown as Pack<BaseItem>,
  science: sciencePack as unknown as Pack<BaseItem>,
  programming: programmingPack as unknown as Pack<BaseItem>,
};

export function practicePack(id: string): Pack<BaseItem> | undefined {
  return PACKS[id];
}

export const PRACTICE_PACKS = Object.keys(PACKS);
