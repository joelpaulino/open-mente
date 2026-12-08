import { afterAll, describe, expect, it } from "vitest";
import { Verifier } from "./verifier.ts";

const v = new Verifier();
afterAll(() => v.close());

type Check = { ok: boolean; reason: string | null };
type Grade = { correct: boolean; score: number; feedback: string; unreadable?: boolean };
type Balance = { ok: boolean; coefficients: number[] | null; reason: string | null };

describe("science checks (units, chemistry)", { timeout: 180_000 }, () => {
  it("verifies quantities with units against an independent computation", async () => {
    // Free fall from 20 m: t = sqrt(2h/g)
    expect(await v.call<Check>("om_check_quantity", ["sqrt(2*20*meter/(9.8*meter/second**2))", "2.02 s", 0.01])).toMatchObject({ ok: true });
    expect(await v.call<Check>("om_check_quantity", ["sqrt(2*20*meter/(9.8*meter/second**2))", "2020 ms", 0.01])).toMatchObject({ ok: true });
    const wrongUnit = await v.call<Check>("om_check_quantity", ["sqrt(2*20*meter/(9.8*meter/second**2))", "2.02 m", 0.01]);
    expect(wrongUnit.ok).toBe(false);
    expect(wrongUnit.reason).toMatch(/different units/);
    expect(await v.call<Check>("om_check_quantity", ["molar_mass('H2SO4')", "98.08 g/mol", 0.005])).toMatchObject({ ok: true });
    expect(await v.call<Check>("om_check_quantity", ["molar_mass('Ca(OH)2')", "74.09 g/mol", 0.005])).toMatchObject({ ok: true });
    expect((await v.call<Check>("om_check_quantity", ["5*kilojoule", "5000 J", 0.001])).ok).toBe(true);
  });

  it("grades learner quantities, including unit conversions and missing units", async () => {
    const g = (resp: string, exp = "2.02 s") => v.call<Grade>("om_grade_quantity", [resp, exp, 0.01]);
    expect(await g("2.02 s")).toMatchObject({ correct: true, score: 1 });
    expect(await g("2020 ms")).toMatchObject({ correct: true });
    expect(await g("2.0 s")).toMatchObject({ correct: true }); // within 1%
    const missing = await g("2.02");
    expect(missing).toMatchObject({ correct: false, score: 0.5 });
    expect(missing.feedback).toMatch(/needs a unit/);
    expect((await g("2.02 m")).feedback).toMatch(/don't measure the same thing/);
    expect(await g("3.5 s")).toMatchObject({ correct: false, score: 0 });
    expect(await g("9.8 m/s^2", "9.81 m/s^2")).toMatchObject({ correct: true });
    expect(await g("3.0 x 10^8 m/s", "299792458 m/s")).toMatchObject({ correct: true });
    expect((await g("2 s s s +")).feedback).toMatch(/couldn't read/);
    // Words that aren't units, and a decimal comma: not read, rather than wrong or a crash (CK8).
    for (const unread of ["2.02 seconds please", "about 2.02 s", "2,02 s"]) expect(await g(unread), unread).toMatchObject({ unreadable: true });
    expect((await g("3 s")).unreadable).toBeUndefined();
    // A quantity written with its name before it.
    expect((await g("t = 2.02 s")).correct).toBe(true);
    expect((await g("t = 3 s")).correct).toBe(false);
  });

  it("balances chemical equations and grades coefficients", async () => {
    expect(await v.call<Balance>("om_balance", [["H2", "O2"], ["H2O"]])).toMatchObject({ ok: true, coefficients: [2, 1, 2] });
    expect(await v.call<Balance>("om_balance", [["C3H8", "O2"], ["CO2", "H2O"]])).toMatchObject({ ok: true, coefficients: [1, 5, 3, 4] });
    expect(await v.call<Balance>("om_balance", [["Fe", "O2"], ["Fe2O3"]])).toMatchObject({ coefficients: [4, 3, 2] });
    expect((await v.call<Balance>("om_balance", [["H2"], ["O2"]])).ok).toBe(false);
    const gb = (r: string) => v.call<Grade>("om_grade_balance", [["H2", "O2"], ["H2O"], r]);
    expect(await gb("2, 1, 2")).toMatchObject({ correct: true });
    expect((await gb("4 2 4")).feedback).toMatch(/simplest form is 2, 1, 2/);
    expect(await gb("1, 1, 1")).toMatchObject({ correct: false });
    expect((await gb("2, 1")).feedback).toMatch(/Give 3 coefficients/);
  });
});
