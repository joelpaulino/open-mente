import { afterAll, describe, expect, it } from "vitest";
import { Verifier, VerifierError } from "./verifier.ts";

// One shared instance: Pyodide + SymPy take ~1–2 s to start (SymPy is cached after the first run).
const v = new Verifier();
afterAll(() => v.close());

type Check = { ok: boolean; reason: string | null };
type Grade = { correct: boolean; parsed: string | null; feedback: string | null; unreadable?: boolean };
type Run = { passed: number; total: number; error?: string; failures?: { test: string; error: string }[] };

describe("verifier (Pyodide + SymPy)", { timeout: 180_000 }, () => {
  it("verifies stated answers against an independent computation", async () => {
    expect(await v.call<Check>("om_check", ["numeric", "integrate(x**2, (x, 0, 3))", "9", [], 1e-9, 1e-9])).toMatchObject({ ok: true });
    expect(await v.call<Check>("om_check", ["numeric", "Rational(1, 3) + Rational(1, 6)", "0.5", [], 1e-9, 1e-9])).toMatchObject({ ok: true });
    const wrong = await v.call<Check>("om_check", ["numeric", "integrate(x**2, (x, 0, 3))", "27", [], 1e-9, 1e-9]);
    expect(wrong.ok).toBe(false);
    expect(wrong.reason).toMatch(/!= computed 9/);
    expect(await v.call<Check>("om_check", ["expression", "diff(sin(x)*x, x)", "x cos(x) + sin(x)", ["x"], 1e-9, 1e-9])).toMatchObject({ ok: true });
    expect(await v.call<Check>("om_check", ["expression", "Matrix([[2,0],[0,3]]).eigenvals()", "x", ["x"], 1e-9, 1e-9])).toMatchObject({ ok: false });
    expect((await v.call<Check>("om_check", ["numeric", "nonsense(", "1", [], 1e-9, 1e-9])).reason).toMatch(/check didn't run/);
  });

  it("grades learner-style input", async () => {
    const g = (kind: string, resp: string, exp: string, vars: string[] = []) => v.call<Grade>("om_grade", [kind, resp, exp, vars, 1e-6, 1e-9]);
    expect((await g("numeric", "3/4", "0.75")).correct).toBe(true);
    expect((await g("numeric", "2^3", "8")).correct).toBe(true);
    expect((await g("numeric", "pi/2", "1.5707963267949")).correct).toBe(true);
    expect((await g("numeric", "0.7", "0.75")).correct).toBe(false);
    expect((await g("expression", "2x cos(x^2)", "2*x*cos(x**2)", ["x"])).correct).toBe(true);
    expect((await g("expression", "(x+1)^2", "x^2 + 2x + 1", ["x"])).correct).toBe(true);
    expect((await g("expression", "x^2 + 1", "x^2 + 2x + 1", ["x"])).correct).toBe(false);
    expect((await g("expression", "[[1,2],[3,4]]", "[[1, 2], [3, 4]]")).correct).toBe(true);
    // An answer written with its name before it, as "the form y = mx + b" asks: the right-hand side is the answer.
    for (const named of ["y = 12x - 16", "y=12x−16", "f(x) = 12x - 16", "y' = 12x - 16", "dy/dx = 12x - 16", " y = 12*x - 16 ", "y^′=12x-16", "f^′(x)=12x-16", "(d y)/(d x)=12x-16", "f''(x) = 12x - 16", "y =\n12x - 16"]) expect(await g("expression", named, "12*x - 16", ["x"])).toMatchObject({ correct: true });
    expect(await g("expression", "y = 12x + 16", "12*x - 16", ["x"])).toMatchObject({ correct: false, parsed: "12*x + 16" });
    expect((await g("numeric", "x = 5", "5")).correct).toBe(true);
    // Not when the name is one of the answer's own variables, or there is more than one "=": still unreadable.
    // The dependent variable may be listed among the item's variables: it is still only a name here.
    expect((await g("expression", "y = 2x", "2*x", ["x", "y"])).correct).toBe(true);
    // A long run of spaces is read (or refused) at once.
    const t0 = Date.now();
    expect((await g("expression", `y${" ".repeat(19990)}x`, "12*x - 16", ["x"])).feedback).toMatch(/couldn't read/);
    expect(Date.now() - t0).toBeLessThan(2000);
    // Written as on paper.
    expect((await g("numeric", "√2", "sqrt(2)")).correct).toBe(true);
    expect((await g("numeric", "2½", "5/2")).correct).toBe(false);
    expect((await g("expression", "x²", "x**2", ["x"])).correct).toBe(true);
    // Read as something it can't mean: not counted, written again (CK8).
    for (const unread of ["sqrt2", "five", "5 cm", "3,5", "idk"]) expect(await g("numeric", unread, "1/2"), unread).toMatchObject({ unreadable: true });
    expect(await g("expression", "2xcos(x^2)", "2*x*cos(x**2)", ["x"])).toMatchObject({ unreadable: true });
    // A wrong answer is still wrong.
    expect(await g("numeric", "0.7", "1/2")).toMatchObject({ correct: false });
    expect((await g("numeric", "0.7", "1/2")).unreadable).toBeUndefined();
    for (const no of ["x = 12x - 16", "y = 12x = 16", "= 3", "y = "]) expect((await g("expression", no, "12*x - 16", ["x"])).feedback).toMatch(/couldn't read/);
    for (const no of ["y == 12x - 16", "y <= 12x - 16", "y != 12x - 16", "y := 12x - 16"]) expect((await g("expression", no, "12*x - 16", ["x"])).correct).toBe(false);
    // What the visual math editor sends (apps/web/src/mathAnswer.ts), read by the same checker.
    expect((await g("numeric", "(3)/(4)", "0.75")).correct).toBe(true);
    expect((await g("numeric", "2sqrt(2)", "2*sqrt(2)")).correct).toBe(true);
    expect((await g("numeric", "(pi)/(2)", "pi/2")).correct).toBe(true);
    expect((await g("numeric", "-(1)/(2)", "-0.5")).correct).toBe(true);
    expect((await g("numeric", "(8)^(1/(3))", "2")).correct).toBe(true);
    expect((await g("expression", "2x cos (x^2)", "2*x*cos(x**2)", ["x"])).correct).toBe(true);
    expect((await g("expression", "e^(2x)sin x", "exp(2*x)*sin(x)", ["x"])).correct).toBe(true);
    expect((await g("expression", "(x+1)^(1/(3))", "(x+1)**(1/3)", ["x"])).correct).toBe(true);
    expect((await g("expression", "Abs(x-1)", "Abs(x-1)", ["x"])).correct).toBe(true);
    expect((await g("expression", "arctan (x)", "atan(x)", ["x"])).correct).toBe(true);
    expect((await g("expression", "ln (x)", "log(x)", ["x"])).correct).toBe(true);
    expect((await g("expression", "[[1,2],[3,(1)/(2)]]", "[[1, 2], [3, 1/2]]")).correct).toBe(true);
    expect((await g("numeric", "(2+(1)/(3))", "7/3")).correct).toBe(true);
    expect((await g("numeric", "log(8, 2)", "3")).correct).toBe(true);
    expect((await g("expression", "(sin(x))^(2)", "sin(x)**2", ["x"])).correct).toBe(true);
    expect((await g("expression", "asin(x)", "asin(x)", ["x"])).correct).toBe(true);
    expect((await g("numeric", "±2", "2")).correct).toBe(false);
    const bad = await g("numeric", "3 +* 4", "7");
    expect(bad).toMatchObject({ correct: false });
    expect(bad.feedback).toMatch(/couldn't read/);
  });

  it("runs learner code against tests", async () => {
    const tests = "assert add(1, 2) == 3\nassert add(-1, 1) == 0\nassert add(2, 2) == 4";
    expect(await v.call<Run>("om_run_code", ["def add(a, b):\n    return a + b", tests])).toMatchObject({ passed: 3, total: 3 });
    const partial = await v.call<Run>("om_run_code", ["def add(a, b):\n    return a - b if a == 2 else a + b", tests]);
    expect(partial).toMatchObject({ passed: 2, total: 3 });
    expect((await v.call<Run>("om_run_code", ["def add(a, b) return", tests])).error).toMatch(/SyntaxError/);
  });

  it("blocks access to the host JavaScript environment", async () => {
    const r = await v.call<Run>("om_run_code", ["import js", "assert True"]);
    expect(r.error).toMatch(/not available here|halted|ImportError/);
    const r2 = await v.call<Run>("om_run_code", ["import pyodide.ffi", "assert True"]);
    expect(r2.error).toMatch(/not available here|halted|ImportError/);
  });

  it("kills runaway code and recovers for the next job", async () => {
    await expect(v.call("om_run_code", ["while True: pass", "assert True"], 1500)).rejects.toBeInstanceOf(VerifierError);
    expect(await v.call<Run>("om_run_code", ["x = 1", "assert x == 1"])).toMatchObject({ passed: 1 });
  });
});
