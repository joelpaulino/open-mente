/** What the state refuses: something not there, a clash with what is, or a request that makes no sense. */
export class StateError extends Error {
  readonly code: "not_found" | "conflict" | "invalid";
  constructor(code: "not_found" | "conflict" | "invalid", message: string) {
    super(message);
    this.code = code;
  }
}
