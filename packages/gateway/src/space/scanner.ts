/**
 * Pulls each finished object of a reply's "sentences" array out of the text while it is still
 * streaming, so a sentence can be checked and shown as soon as the model has written it — not when
 * the whole reply is done. It only finds where each object starts and ends; parsing and checking
 * stay with the caller.
 */
export class SentenceScanner {
  #text = "";
  /** Next character to look at. */
  #at = 0;
  #state: "seek" | "array" | "done" = "seek";
  /** Inside an object: where it started, how deep the braces are, and string state. */
  #start = -1;
  #depth = 0;
  #inString = false;
  #escaped = false;

  /** Add the next piece of the reply; returns the JSON text of each object completed by it. */
  feed(delta: string): string[] {
    this.#text += delta;
    const out: string[] = [];
    if (this.#state === "seek") {
      const m = /"sentences"\s*:\s*\[/.exec(this.#text);
      if (!m) return out;
      this.#at = m.index + m[0].length;
      this.#state = "array";
    }
    while (this.#state === "array" && this.#at < this.#text.length) {
      const ch = this.#text[this.#at]!;
      if (this.#start < 0) {
        // Between objects: an object opens, or the array closes.
        if (ch === "{") {
          this.#start = this.#at;
          this.#depth = 1;
        } else if (ch === "]") this.#state = "done";
      } else if (this.#inString) {
        if (this.#escaped) this.#escaped = false;
        else if (ch === "\\") this.#escaped = true;
        else if (ch === '"') this.#inString = false;
      } else if (ch === '"') this.#inString = true;
      else if (ch === "{") this.#depth++;
      else if (ch === "}" && --this.#depth === 0) {
        out.push(this.#text.slice(this.#start, this.#at + 1));
        this.#start = -1;
      }
      this.#at++;
    }
    return out;
  }
}
