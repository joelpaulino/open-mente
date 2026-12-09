import type { Config } from "../config.ts";
import { visionChain } from "../models/vision.ts";
import { PHOTO_BYTES } from "../phone/limits.ts";
import type { GradePhoto } from "../session/grading.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { HttpError } from "./http.ts";

/** A photo, as an answer is sent with one (PH9): base64, at most as large as the phone makes them. */
export const PHOTO_BASE64 = Math.ceil(PHOTO_BYTES / 3) * 4 + 4;
/** A request that may carry one: the photo, and room for the rest of the answer. */
export const PHOTO_BODY = PHOTO_BASE64 + 64 * 1024;

/** What the grader writes when a photo shows no answer: not counted, as an answer that couldn't be read isn't (CK8). */
export const NO_ANSWER = "[no answer in the photo]";
export function unanswered(transcript: string | undefined): boolean {
  return !transcript?.trim() || transcript.trim() === NO_ANSWER;
}
export const UNANSWERED = "No answer could be read in that photo. It isn't counted: take it again, or type your answer.";

/**
 * A photo of handwritten work to grade from (PH9): a JPEG, as the phone makes them, and the grader's models that can see
 * it. Refused when it isn't one, or when no grading model can be given a picture.
 */
export async function photoToGrade(base64: string, config: Config, openrouter: OpenRouterPrices | undefined): Promise<GradePhoto> {
  const data = Buffer.from(base64, "base64");
  if (data.length < 100 || data.length > PHOTO_BYTES || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) throw new HttpError(422, "bad_photo", "That photo couldn't be used. Take it again.");
  const chain = await visionChain(config, "grader", { openrouter });
  if (!chain.length) throw new HttpError(409, "no_vision", "Your grading model can't see pictures. Read the photo into text and submit that, or choose a model that can.");
  return { data, chain };
}
