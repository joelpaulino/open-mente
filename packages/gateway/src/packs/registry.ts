import { mathPack } from "./math/pack.ts";
import { historyPack } from "./history/pack.ts";
import { programmingPack } from "./programming/pack.ts";
import { sciencePack } from "./science/pack.ts";
import { writingPack } from "./writing/pack.ts";
import type { BaseItem, Pack } from "./types.ts";

/** Packs with practice. Other packs (visual-art, general) get lessons and checks only. */
const PACKS: Record<string, Pack<BaseItem>> = {
  math: mathPack as unknown as Pack<BaseItem>,
  science: sciencePack as unknown as Pack<BaseItem>,
  programming: programmingPack as unknown as Pack<BaseItem>,
  history: historyPack as unknown as Pack<BaseItem>,
  writing: writingPack as unknown as Pack<BaseItem>,
};

export function practicePack(id: string): Pack<BaseItem> | undefined {
  return PACKS[id];
}

export const PRACTICE_PACKS = Object.keys(PACKS);
