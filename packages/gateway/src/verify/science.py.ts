/**
 * Science helpers for the verifier's Python: quantities with units (sympy.physics.units),
 * molar masses, and chemical equation balancing. Loaded before the sandbox block in PRELUDE.
 */
export const SCIENCE_PRELUDE = String.raw`
import re as _re
from functools import reduce as _reduce
import sympy.physics.units as _u
from sympy.physics.units import convert_to as _convert_to
from sympy.physics.units.quantities import Quantity as _Quantity

_kJ = 1000 * _u.joule
_kW = 1000 * _u.watt
_cal = sp.Rational(4184, 1000) * _u.joule
_kcal = 1000 * _cal
_M = _u.mole / _u.liter

# Short symbols a learner types, and long names a generated check may use.
_UNITS = {
    "m": _u.meter, "km": _u.kilometer, "cm": _u.centimeter, "mm": _u.millimeter, "nm": _u.nanometer, "um": _u.micrometer, "µm": _u.micrometer,
    "s": _u.second, "ms": _u.millisecond, "min": _u.minute, "h": _u.hour, "hr": _u.hour,
    "kg": _u.kilogram, "g": _u.gram, "mg": _u.milligram,
    "N": _u.newton, "J": _u.joule, "kJ": _kJ, "eV": _u.electronvolt, "cal": _cal, "kcal": _kcal,
    "W": _u.watt, "kW": _kW, "Pa": _u.pascal, "kPa": 1000 * _u.pascal, "atm": _u.atmosphere, "bar": _u.bar,
    "L": _u.liter, "mL": _u.milliliter, "mol": _u.mole, "mmol": _u.mole / 1000, "M": _M,
    "K": _u.kelvin, "A": _u.ampere, "V": _u.volt, "C": _u.coulomb, "Hz": _u.hertz, "ohm": _u.ohm, "Ω": _u.ohm, "T": _u.tesla,
}
_LONG = {name: getattr(_u, name) for name in (
    "meter", "kilometer", "centimeter", "millimeter", "nanometer", "micrometer", "second", "millisecond", "minute", "hour",
    "kilogram", "gram", "milligram", "newton", "joule", "electronvolt", "watt", "pascal", "atmosphere", "bar", "liter",
    "milliliter", "mole", "kelvin", "ampere", "volt", "coulomb", "hertz", "ohm", "tesla",
    "speed_of_light", "gravitational_constant", "avogadro_number", "boltzmann_constant", "planck",
)}
_LONG.update({"kilojoule": _kJ, "kilowatt": _kW, "calorie": _cal, "kilocalorie": _kcal, "molar": _M})
_BASE = [_u.meter, _u.kilogram, _u.second, _u.ampere, _u.kelvin, _u.mole, _u.candela]

# Standard atomic weights (IUPAC conventional values, g/mol).
_ATOMIC = {
    "H": 1.008, "He": 4.0026, "Li": 6.94, "Be": 9.0122, "B": 10.81, "C": 12.011, "N": 14.007, "O": 15.999, "F": 18.998,
    "Ne": 20.180, "Na": 22.990, "Mg": 24.305, "Al": 26.982, "Si": 28.085, "P": 30.974, "S": 32.06, "Cl": 35.45, "Ar": 39.948,
    "K": 39.098, "Ca": 40.078, "Sc": 44.956, "Ti": 47.867, "V": 50.942, "Cr": 51.996, "Mn": 54.938, "Fe": 55.845,
    "Co": 58.933, "Ni": 58.693, "Cu": 63.546, "Zn": 65.38, "Ga": 69.723, "Ge": 72.630, "As": 74.922, "Se": 78.971,
    "Br": 79.904, "Kr": 83.798, "Rb": 85.468, "Sr": 87.62, "Y": 88.906, "Zr": 91.224, "Nb": 92.906, "Mo": 95.95,
    "Ag": 107.87, "Cd": 112.41, "Sn": 118.71, "Sb": 121.76, "I": 126.90, "Xe": 131.29, "Cs": 132.91, "Ba": 137.33,
    "Pt": 195.08, "Au": 196.97, "Hg": 200.59, "Pb": 207.2, "U": 238.03,
}

def _formula_counts(formula):
    """'Ca(OH)2' -> {'Ca': 1, 'O': 2, 'H': 2}. Charges like '+'/'2-' and states like '(aq)' are ignored."""
    f = _re.sub(r"\((s|l|g|aq)\)", "", formula.strip())
    f = _re.sub(r"\^?\d*[+-]$", "", f)
    tokens = _re.findall(r"[A-Z][a-z]?|\d+|\(|\)|\[|\]", f)
    if "".join(tokens) != f.replace(" ", ""):
        raise ValueError(f"can't read formula {formula!r}")
    stack = [{}]
    i = 0
    while i < len(tokens):
        t = tokens[i]
        if t in "([":
            stack.append({})
        elif t in ")]":
            group = stack.pop()
            mult = int(tokens[i + 1]) if i + 1 < len(tokens) and tokens[i + 1].isdigit() else 1
            if mult != 1:
                i += 1
            for el, n in group.items():
                stack[-1][el] = stack[-1].get(el, 0) + n * mult
        elif t.isdigit():
            raise ValueError(f"can't read formula {formula!r}")
        else:
            if t not in _ATOMIC:
                raise ValueError(f"unknown element {t}")
            n = int(tokens[i + 1]) if i + 1 < len(tokens) and tokens[i + 1].isdigit() else 1
            if n != 1:
                i += 1
            stack[-1][t] = stack[-1].get(t, 0) + n
        i += 1
    if len(stack) != 1:
        raise ValueError(f"unbalanced brackets in {formula!r}")
    return stack[0]

def molar_mass(formula):
    """Molar mass as a quantity in g/mol, usable inside checks: molar_mass("H2SO4")."""
    m = sum(_ATOMIC[el] * n for el, n in _formula_counts(formula).items())
    return sp.Float(m, 8) * _u.gram / _u.mole

def _science_ns():
    ns = dict(_NS)
    ns.update(_LONG)
    ns.update(_UNITS)
    ns["units"] = _u
    ns["molar_mass"] = molar_mass
    ns["convert_to"] = _convert_to
    ns["celsius"] = celsius
    ns["fahrenheit"] = fahrenheit
    return ns

# Temperatures on a scale (°C, °F) are affine, so SymPy units can't hold them: read them as kelvin.
# A bare "C" is coulombs, so Celsius needs a degree sign, "degC" or "celsius".
_TEMP = _re.compile(r"^\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s*(°\s*C|°\s*F|degC|degF|celsius|fahrenheit|°)\s*$", _re.IGNORECASE)

def _norm_temp(text):
    t = text.strip().replace("−", "-").replace("º", "°").replace("℃", "°C").replace("℉", "°F")
    return _re.sub(r"\bdeg\s+([CF])\b", r"deg\g<1>", t, flags=_re.IGNORECASE)

def _temperature(text, default="C"):
    """(kelvin, scale) for "25 °C" / "77 °F" / "25 celsius" / "25 ℃", else None. A bare "°" takes
    default (the expected answer's scale)."""
    m = _TEMP.match(_norm_temp(text))
    if not m:
        return None
    v = float(m.group(1))
    unit = m.group(2).replace(" ", "").lower()
    scale = default if unit == "°" else ("F" if unit in ("°f", "degf", "fahrenheit") else "C")
    if scale == "F":
        return ((v - 32) * 5 / 9 + 273.15, "F")
    return (v + 273.15, "C")

def _in_scale(kelvin, scale):
    return kelvin - 273.15 if scale == "C" else (kelvin - 273.15) * 9 / 5 + 32

def celsius(v):
    return (sp.Float(v) + sp.Rational(27315, 100)) * _u.kelvin

def fahrenheit(v):
    return ((sp.Float(v) - 32) * sp.Rational(5, 9) + sp.Rational(27315, 100)) * _u.kelvin

def _kelvin_value(q):
    """A quantity's value in kelvin, or None if it isn't a temperature."""
    try:
        r = sp.simplify(_base(q) / _u.kelvin)
        if r.atoms(_Quantity) or r.free_symbols:
            return None
        return float(sp.N(r))
    except Exception:
        return None

def _sig_figs(text):
    """Significant figures in the number a learner typed ("0.0250 g" -> 3, "2.0e3" -> 2, "300" -> 1)."""
    m = _re.search(r"[-+]?(\d+\.?\d*|\.\d+)(?:\s*(?:[eE]|[x×*]\s*10\^?)\s*[-+]?\d+)?", text.replace("−", "-"))
    if not m:
        return None
    digits = m.group(1)
    if "." in digits:
        d = digits.replace(".", "").lstrip("0")
        return max(len(d), 1)
    return max(len(digits.lstrip("0").rstrip("0")), 1)

def _parse_quantity(text, default_scale="C"):
    temp = _temperature(text, default_scale)
    if temp is not None:
        return sp.Float(temp[0]) * _u.kelvin
    t = text.strip().replace("−", "-").replace("×", "*").replace("·", "*")
    t = _re.sub(r"(\d)\s*[x×]\s*10\s*\^", r"\1*10^", t)  # 3.0 x 10^8
    if not t or len(t) > 300:
        raise ValueError("empty or too long")
    return parse_expr(t, local_dict=_science_ns(), transformations=_TRANSFORMS, evaluate=True)

def _has_units(q):
    return bool(sp.sympify(q).atoms(_Quantity))

def _base(q):
    return _convert_to(sp.sympify(q), _BASE)

def _same_quantity(a, b, rel, temperature=False, kelvin_side=False):
    """(ok, reason): same dimension and value within relative tolerance. Temperatures on a scale are
    compared in degrees (1% of 298 K would allow 3 degrees): within rel of the reading, at least 0.2°
    — or 0.5 when one side is in kelvin, which is usually rounded (273 K for 0 °C)."""
    if temperature:
        ka, kb = _kelvin_value(a), _kelvin_value(b)
        if ka is None or kb is None:
            return False, "units"
        # A kelvin side may be a small value or a temperature change (5 K), so the reading is the
        # smaller of kelvin and degrees: 7 K must not pass for 5 K.
        reading = min(abs(kb), abs(kb - 273.15)) if kelvin_side else abs(kb - 273.15)
        return abs(ka - kb) <= max(rel * reading, 0.5 if kelvin_side else 0.2), "value"
    ratio = sp.simplify(_base(a) / _base(b))
    if ratio.atoms(_Quantity) or ratio.free_symbols:
        return False, "units"
    r = complex(sp.N(ratio))
    return abs(r - 1) <= rel, "value"

def _unit_part(q):
    coeff, rest = sp.sympify(q).as_coeff_Mul()
    return coeff, rest

def om_check_quantity(check, stated, rel):
    try:
        ns = _science_ns()
        ns["sp"] = sp
        computed = eval(compile(check, "<check>", "eval"), {"__builtins__": {}}, ns)
    except Exception as err:
        return {"ok": False, "reason": f"check didn't run: {type(err).__name__}: {err}"}
    try:
        expected = _parse_quantity(stated)
    except Exception as err:
        return {"ok": False, "reason": f"stated answer doesn't parse: {err}"}
    if _has_units(computed) != _has_units(expected):
        return {"ok": False, "reason": "the check and the stated answer disagree about having units"}
    # Degrees whenever a scale is involved, or the check computes a temperature.
    stated_scale = _temperature(stated)
    is_temp = stated_scale is not None or (_kelvin_value(computed) is not None and _has_units(computed))
    ok, why = _same_quantity(computed, expected, rel, is_temp, kelvin_side=stated_scale is None)
    if not ok and is_temp and why == "value" and stated_scale is not None:
        kc = _kelvin_value(computed)
        if kc is not None:
            return {"ok": False, "reason": f"stated answer {stated} != computed {_in_scale(kc, stated_scale[1]):.4g} °{stated_scale[1]}"}
    if ok:
        return {"ok": True, "reason": None}
    shown = sp.sstr(sp.N(computed, 6))
    if why == "value":
        # Say it in the stated answer's own unit: "computed 10 m/s", not "10.0*meter/second".
        try:
            _, unit = _unit_part(expected)
            value = sp.N(sp.simplify(_base(computed) / _base(unit)), 6)
            unit_text = _re.sub(r"^\s*[-+]?[\d.]+(?:[eE][-+]?\d+)?(?:\s*[x\u00d7*]\s*10\^?[-+]?\d+)?\s*", "", stated)
            shown = f"{float(value):g} {unit_text}".strip()
        except Exception:
            pass
    return {"ok": False, "reason": f"stated answer {stated} != computed {shown}" + (" (different units)" if why == "units" else "")}

def om_grade_quantity(response, expected, rel, sig=None):
    # "v = 9.8 m/s": the quantity named before it is given.
    response = _answer_side(response, expected)
    exp_temp = _temperature(expected)
    scale = exp_temp[1] if exp_temp else "C"
    resp_temp = _temperature(response, scale)
    unreadable = {"correct": False, "score": 0, "unreadable": True, "feedback": "I couldn't read that. Write a number and a unit, like 9.8 m/s^2 or 2.0 kJ/mol."}
    try:
        got = _parse_quantity(response, scale)
    except Exception:
        return unreadable
    # A word that isn't a unit ("metres", "about", "down"), or a comma where a decimal point was meant: not read.
    if isinstance(got, (tuple, sp.Tuple)) or any(type(s) is sp.Symbol for s in getattr(got, "free_symbols", set())):
        return unreadable
    want = _parse_quantity(expected)
    if _has_units(want) and not _has_units(got):
        coeff, unit = _unit_part(want)
        try:
            if abs(complex(sp.N(got)) - complex(sp.N(coeff))) <= rel * abs(complex(sp.N(coeff))):
                return {"correct": False, "score": 0.5, "feedback": f"Right number, but it needs a unit ({sp.sstr(unit)})."}
        except Exception:
            pass
        return {"correct": False, "score": 0, "feedback": "Include a unit with your answer."}
    is_temp = exp_temp is not None or resp_temp is not None
    try:
        ok, why = _same_quantity(got, want, rel, is_temp, kelvin_side=exp_temp is None or resp_temp is None)
    except Exception:
        return unreadable
    if ok:
        # Precision is part of the answer when the problem asks for it (lab-style questions).
        given = _sig_figs(response) if sig else None
        if sig and given is not None and given != int(sig):
            return {"correct": False, "score": 0.75, "feedback": f"Right value, but give it to {int(sig)} significant figures (you gave {given})."}
        return {"correct": True, "score": 1, "feedback": "Correct."}
    if why == "units":
        return {"correct": False, "score": 0, "feedback": f"Those units don't measure the same thing as the answer (expected something like {sp.sstr(_unit_part(want)[1])})."}
    if is_temp and resp_temp is not None:
        return {"correct": False, "score": 0, "feedback": f"Not quite. I read your answer as {_in_scale(resp_temp[0], resp_temp[1]):.4g} °{resp_temp[1]}."}
    return {"correct": False, "score": 0, "feedback": f"Not quite. I read your answer as {sp.sstr(sp.N(got, 4))}."}

def om_balance(reactants, products):
    """Smallest whole-number coefficients that balance the equation, or an error."""
    species = list(reactants) + list(products)
    counts = [_formula_counts(f) for f in species]
    elements = sorted({el for c in counts for el in c})
    rows = [[(c.get(el, 0) if i < len(reactants) else -c.get(el, 0)) for i, c in enumerate(counts)] for el in elements]
    space = sp.Matrix(rows).nullspace()
    if len(space) != 1:
        return {"ok": False, "reason": "the equation doesn't have exactly one balanced form", "coefficients": None}
    v = space[0]
    denom = _reduce(sp.ilcm, [sp.fraction(sp.nsimplify(x))[1] for x in v], 1)
    ints = [int(x * denom) for x in v]
    if all(x < 0 for x in ints):
        ints = [-x for x in ints]
    if any(x <= 0 for x in ints):
        return {"ok": False, "reason": "no balanced form with positive coefficients", "coefficients": None}
    g = _reduce(math.gcd, ints)
    return {"ok": True, "reason": None, "coefficients": [x // g for x in ints]}

def om_grade_balance(reactants, products, response):
    want = om_balance(reactants, products)["coefficients"]
    nums = _re.findall(r"\d+", response or "")
    if len(nums) != len(want):
        return {"correct": False, "score": 0, "unreadable": True, "feedback": f"Give {len(want)} coefficients, one per substance, like {', '.join('1' for _ in want)}."}
    got = [int(n) for n in nums]
    if any(n <= 0 for n in got):
        return {"correct": False, "score": 0, "unreadable": True, "feedback": "Coefficients must be positive whole numbers."}
    # Proportional to the minimal solution: balanced. Minimal is preferred.
    k = sp.Rational(got[0], want[0])
    if all(sp.Rational(g, w) == k for g, w in zip(got, want)):
        if k == 1:
            return {"correct": True, "score": 1, "feedback": "Balanced."}
        return {"correct": True, "score": 1, "feedback": f"Balanced. The simplest form is {', '.join(map(str, want))}."}
    return {"correct": False, "score": 0, "feedback": "Not balanced yet. Count each element on both sides."}
`;
