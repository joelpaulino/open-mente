import { describe, expect, it } from "vitest";
import { approaches, limitOf, readGraph, settles } from "./graph.ts";

/**
 * Limits whose answers are known, and what the graph says of each. What a limit approaches is read
 * off values close to the point, so the rule is: a number or an infinity only when the values show
 * it; otherwise "can't be read off them". Never a wrong number. [what is typed, the true answer, what is said]
 */
const KNOWN: [string, string, string][] = [
  ["lim x->2 (x^2 - 4)/(x - 2)", "4", "As x → 2, y approaches 4 (the function has no value at x = 2 itself)."],
  ["lim x->0 sin(x)/x", "1", "As x → 0, y approaches 1 (the function has no value at x = 0 itself)."],
  ["lim x->0 (1 - cos(x))/x^2", "0.5", "As x → 0, y approaches 0.5 (the function has no value at x = 0 itself)."],
  ["lim x->0 (e^x - 1)/x", "1", "As x → 0, y approaches 1 (the function has no value at x = 0 itself)."],
  ["lim x->inf (1 + 1/x)^x", "2.7183", "As x → +∞, y approaches 2.7183."],
  ["lim x->0 (1 + x)^(1/x)", "2.7183", "As x → 0, y approaches 2.7183 (the function has no value at x = 0 itself)."],
  ["lim x->0+ x^x", "1", "As x → 0 from the right, y approaches 1."],
  ["lim x->0+ x*log(x)", "0", "As x → 0 from the right, y approaches 0."],
  ["lim x->0+ sqrt(x)", "0", "As x → 0 from the right, y approaches 0."],
  ["lim x->0 sqrt(x)", "0, right only", "As x → 0, y approaches 0 (no values were found to the left of x = 0)."],
  ["lim x->0+ log(x)", "-inf", "As x → 0 from the right, y grows without bound (→ −∞)."],
  ["lim x->0 1/x", "-inf / +inf", "As x → 0, y grows without bound (→ −∞) from the left and grows without bound (→ +∞) from the right: the two sides differ, so there is no limit."],
  ["lim x->0 1/x^2", "+inf", "As x → 0, y grows without bound (→ +∞)."],
  ["lim x->pi/2 tan(x)", "+inf / -inf", "As x → 1.5708, y grows without bound (→ +∞) from the left and grows without bound (→ −∞) from the right: the two sides differ, so there is no limit."],
  ["lim x->0 sin(1/x)", "none", "As x → 0, the values don't settle on a number that can be read off them."],
  ["lim x->0 x*sin(1/x)", "0", "As x → 0, y approaches 0 (the function has no value at x = 0 itself)."],
  ["lim x->2 floor(x)", "1 / 2", "As x → 2, y approaches 1 from the left and approaches 2 from the right: the two sides differ, so there is no limit."],
  ["lim x->0 abs(x)/x", "-1 / 1", "As x → 0, y approaches −1 from the left and approaches 1 from the right: the two sides differ, so there is no limit."],
  ["lim x->1 (x^2 - 1)/(x - 1)", "2", "As x → 1, y approaches 2 (the function has no value at x = 1 itself)."],
  ["lim x->2 (x^3 - 8)/(x - 2)", "12", "As x → 2, y approaches 12 (the function has no value at x = 2 itself)."],
  ["lim x->0 (sqrt(x + 4) - 2)/x", "0.25", "As x → 0, y approaches 0.25 (the function has no value at x = 0 itself)."],
  ["lim x->inf sqrt(x^2 + x) - x", "0.5", "As x → +∞, y approaches 0.5."],
  ["lim x->inf sin(x)/x", "0", "As x → +∞, y approaches 0."],
  ["lim x->inf sin(x)", "none", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->-inf x/(x + 1)", "1", "As x → −∞, y approaches 1."],
  ["lim x->inf e^(-x)", "0", "As x → +∞, y approaches 0."],
  ["lim x->inf e^x", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->inf x^3 - x", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->1000 (x^2 - 1000000)/(x - 1000)", "2000", "As x → 1000, y approaches 2000 (the function has no value at x = 1000 itself)."],
  ["lim x->100 x^2", "10000", "As x → 100, y approaches 10000."],
  ["lim x->3 x^7", "2187", "As x → 3, y approaches 2187."],
  ["lim x->7 e^x", "1096.6332", "As x → 7, y approaches 1096.6332."],
  ["lim x->0 5000 - x^2", "5000", "As x → 0, y approaches 5000."],
  ["lim x->inf 2000 - 1/x", "2000", "As x → +∞, y approaches 2000."],
  ["lim x->0 sin(pi/x)", "none", "As x → 0, the values don't settle on a number that can be read off them."],
  ["lim x->0 cos(2*pi/x)", "none", "As x → 0, the values don't settle on a number that can be read off them."],
  ["lim x->inf sin(pi*x)", "none", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->inf cos(2*pi*x)", "none", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->0 20x", "0", "As x → 0, y approaches 0."],
  ["lim x->0 1000000*x", "0", "As x → 0, y approaches 0."],
  ["lim x->0 sin(200x)", "0", "As x → 0, y approaches 0."],
  ["lim x->0 sin(1000x)/x", "1000", "As x → 0, y approaches 1000 (the function has no value at x = 0 itself)."],
  ["lim x->0 (e^(100x) - 1)/x", "100", "As x → 0, y approaches 100 (the function has no value at x = 0 itself)."],
  ["lim x->0 sqrt(abs(x))", "0", "As x → 0, y approaches 0."],
  ["lim x->1+ sqrt(x - 1)", "0", "As x → 1 from the right, y approaches 0."],
  ["lim x->0+ e^(1/x)", "+inf", "As x → 0 from the right, y grows without bound (→ +∞)."],
  ["lim x->inf (e^x + 1)/(e^x - 1)", "1", "As x → +∞, y approaches 1."],
  ["lim x->inf log(x)", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->inf sqrt(x)", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->inf x/100", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->0 1/sqrt(abs(x))", "+inf", "As x → 0, y grows without bound (→ +∞)."],
  ["lim x->0+ x^0.0005", "0 (too slow to tell)", "As x → 0 from the right, the values don't settle on a number that can be read off them."],
  ["lim x->inf x^0.0001", "+inf (too slow to tell)", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->inf log(x)/5000", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->inf 3 + log(x)/5000", "+inf (hard)", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->0+ 1/log(x)^3", "0 (slow)", "As x → 0 from the right, the values don't settle on a number that can be read off them."],
  ["lim x->inf 1/log(x)", "0 (slow)", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->inf 1 - 1/log(x)", "1 (slow)", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->0+ x^0.01", "0 (slow)", "As x → 0 from the right, the values don't settle on a number that can be read off them."],
  ["lim x->0.00001 1/(x - 0.00001)", "-inf / +inf at 0.00001", "As x → 0.00001, y grows without bound (→ −∞) from the left and grows without bound (→ +∞) from the right: the two sides differ, so there is no limit."],
  ["lim x->0 x/1000000 + 0.00001", "0.00001", "As x → 0, y approaches 0.00001."],
  ["lim x->10 x^4", "10000", "As x → 10, y approaches 10000."],
  ["lim x->0 x^x", "1, right only", "As x → 0, y approaches 1 (no values were found to the left of x = 0)."],
  ["lim y->0 sin(y)/y", "1", "As y → 0, the value approaches 1 (the function has no value at y = 0 itself)."],
  ["\\lim_{x \\to 2} \\frac{x^2-4}{x-2} = 4", "4", "As x → 2, y approaches 4 (the function has no value at x = 2 itself)."],
  ["\\displaystyle\\lim_{x\\to 2} x^2", "4", "As x → 2, y approaches 4."],
  ["L = \\lim_{x\\to 2} x^2", "4", "As x → 2, y approaches 4."],
  ["\\(\\lim_{x \\to 2} x^2\\)", "4", "As x → 2, y approaches 4."],
  ["lim_{x \\to 2} x^2", "4", "As x → 2, y approaches 4."],
  ["lim x->(pi/2) sin(x)", "1", "As x → 1.5708, y approaches 1."],
  ["limit as x approaches 2 of x^2", "4", "As x → 2, y approaches 4."],
  ["lim x->2, x^2", "4", "As x → 2, y approaches 4."],
  ["lim x->2(x^2-4)/(x-2)", "4", "As x → 2, y approaches 4 (the function has no value at x = 2 itself)."],
  ["\\lim_{x \\to 0} \\frac{\\sin|x|}{x}", "-1 / 1", "As x → 0, y approaches −1 from the left and approaches 1 from the right: the two sides differ, so there is no limit."],
  ["\\lim_{n \\to \\infty} \\left(1+\\frac{1}{n}\\right)^n", "2.7183", "As n → +∞, y approaches 2.7183."],
  ["\\lim_{\\theta \\to 0} \\frac{\\sin\\theta}{\\theta}", "1", "As theta → 0, y approaches 1 (the function has no value at theta = 0 itself)."],
  ["lim x->0 x^3", "0", "As x → 0, y approaches 0."],
  ["lim x->0 x^5", "0", "As x → 0, y approaches 0."],
  ["lim x->2 (x-2)^3", "0", "As x → 2, y approaches 0."],
  ["lim x->0 sin(x)^3", "0", "As x → 0, y approaches 0."],
  ["lim x->0 x-sin(x)", "0", "As x → 0, y approaches 0."],
  ["lim x->0 x^4*sin(1/x)", "0", "As x → 0, y approaches 0 (the function has no value at x = 0 itself)."],
  ["lim x->0 x^3*log(abs(x))", "0", "As x → 0, y approaches 0 (the function has no value at x = 0 itself)."],
  ["lim x->inf 1/x^2", "0", "As x → +∞, y approaches 0."],
  ["lim x->inf 5/x^4", "0", "As x → +∞, y approaches 0."],
  ["lim x->inf 1/(x^2+1)", "0", "As x → +∞, y approaches 0."],
  ["lim x->inf sin(x)/x^2", "0", "As x → +∞, y approaches 0."],
  ["lim x->2 (x-2)^4", "0", "As x → 2, y approaches 0."],
  ["lim x->0 x^2/1000000", "0", "As x → 0, y approaches 0."],
  ["lim x->0 (1-cos(x))^2", "0", "As x → 0, y approaches 0."],
  ["lim x->0+ 1/log(x)^8", "0 (slow)", "As x → 0 from the right, the values don't settle on a number that can be read off them."],
  ["lim x->inf 1/(x-1000000)^2", "0", "As x → +∞, y approaches 0."],
  ["lim x->1000 x^2", "1000000", "As x → 1000, y approaches 1000000."],
  ["lim x->50 x^3", "125000", "As x → 50, y approaches 125000."],
  ["lim x->100 x^4", "100000000", "As x → 100, y approaches 100000000."],
  ["lim x->7777 x^2", "60481729", "As x → 7777, y approaches 60481729."],
  ["lim x->20 e^x", "485165195.4098", "As x → 20, y approaches 485165195.4098."],
  ["lim x->100000 x^2", "1e10", "As x → 100000, y approaches 10000000000."],
  ["lim x->1000000 x^2", "1e12", "As x → 1000000, y approaches 1000000000000."],
  ["lim x->40 e^x", "2.3538527e17", "As x → 40, y approaches 235385266837020000."],
  ["lim x->1000000000 (x^2-1000000000000000000)/(x-1000000000)", "2e9", "As x → 1000000000, y approaches 2000000000 (the function has no value at x = 1000000000 itself)."],
  ["lim x->100000000 floor(x)", "99999999 / 1e8", "As x → 100000000, y approaches 99999999 from the left and approaches 100000000 from the right: the two sides differ, so there is no limit."],
  ["lim x->inf e^x/x^100", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->inf e^x/x^300", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->0+ e^(1/x)*x^300", "+inf", "As x → 0 from the right, y grows without bound (→ +∞)."],
  ["lim x->inf log(x)/(1+log(x)/100)", "100 (slow)", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->inf 100*atan(log(x)/100)", "157.08 (slow)", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->0+ sin(log(x)/100)", "none (slow swing)", "As x → 0 from the right, the values don't settle on a number that can be read off them."],
  ["lim x->0 x==0 ? 5 : 1", "1", "As x → 0, y approaches 1."],
  ["lim x->1 x==1 ? 5 : 2x", "2", "As x → 1, y approaches 2."],
  ["lim x->3 x^2", "9", "As x → 3, y approaches 9."],
  ["lim x->pi sin(x)", "0", "As x → 3.1416, y approaches 0."],
  ["lim x->pi/2 cos(x)", "0", "As x → 1.5708, y approaches 0."],
  ["lim x->0.1 3x-0.3", "0", "As x → 0.1, y approaches 0."],
  ["lim x->0.7 x^2-0.49", "0", "As x → 0.7, y approaches 0."],
  ["lim x->pi/6 sin(x)-0.5", "0", "As x → 0.5236, y approaches 0."],
  ["lim x->0+ sqrt(x) + 0.001", "0.001", "As x → 0 from the right, y approaches 0.001."],
  ["lim x->0+ 10*sqrt(x) + 0.01", "0.01", "As x → 0 from the right, y approaches 0.01."],
  ["lim x->0 cbrt(x) + 0.01", "0.01", "As x → 0, y approaches 0.01."],
  ["lim x->0+ sqrt(x) - 0.001", "-0.001", "As x → 0 from the right, y approaches −0.001."],
  ["lim x->0 100*abs(x) + 0.0005", "0.0005", "As x → 0, y approaches 0.0005."],
  ["lim x->inf 1/sqrt(x) + 0.001", "0.001", "As x → +∞, y approaches 0.001."],
  ["lim x->inf 1000/x + 0.0001", "0.0001", "As x → +∞, y approaches 0.0001."],
  ["lim x->0 1000x + 0.01", "0.01", "As x → 0, y approaches 0.01."],
  ["lim x->0 abs(x)^0.3+0.02*sign(x)", "-0.02 / 0.02", "As x → 0, y approaches −0.02 from the left and approaches 0.02 from the right: the two sides differ, so there is no limit."],
  ["lim x->1 1/(x-1) - 2/(x^2-1)", "0.5", "As x → 1, y approaches 0.5 (the function has no value at x = 1 itself)."],
  ["lim x->2 1/(x-2) - 4/(x^2-4)", "0.25", "As x → 2, y approaches 0.25 (the function has no value at x = 2 itself)."],
  ["lim x->0 1/x - 1/sin(x)", "0", "As x → 0, y approaches 0 (the function has no value at x = 0 itself)."],
  ["lim x->0+ x^0.00000001", "0 (too slow to tell)", "As x → 0 from the right, the values don't settle on a number that can be read off them."],
  ["lim x->0+ 1+0.000000001*log(x)", "-inf (too slow to tell)", "As x → 0 from the right, the values don't settle on a number that can be read off them."],
  ["lim x->0 3+0.0000001*sin(1/x)", "none, within 1e-7 of 3", "As x → 0, the values don't settle on a number that can be read off them."],
  ["lim x->0 x==0 ? 2.0003 : 2+x*sin(1/x)", "2", "As x → 0, y approaches 2."],
  ["lim x->2 x==2 ? 4.0001 : (x^2-4)/(x-2)", "4", "As x → 2, y approaches 4."],
  ["lim x->0 x==0 ? 1.0002 : sin(x)/x", "1", "As x → 0, y approaches 1."],
  ["lim x->0 (e^x-1-x)/x^2", "0.5", "As x → 0, y approaches 0.5 (the function has no value at x = 0 itself)."],
  ["lim x->0 (x - sin(x))/x^3", "0.1667", "As x → 0, y approaches 0.1667 (the function has no value at x = 0 itself)."],
  ["lim x->0 (tan(x) - x)/x^3", "0.3333", "As x → 0, y approaches 0.3333 (the function has no value at x = 0 itself)."],
  ["lim x->0 (sqrt(1+x)-1-x/2)/x^2", "-0.125", "As x → 0, y approaches −0.125 (the function has no value at x = 0 itself)."],
  ["lim x->0 x^2*cos(1/x)", "0", "As x → 0, y approaches 0 (the function has no value at x = 0 itself)."],
  ["lim x->0 x*sin(1/x)^2", "0", "As x → 0, y approaches 0 (the function has no value at x = 0 itself)."],
  ["lim x->3 (x^2-9)/(x-3)", "6", "As x → 3, y approaches 6 (the function has no value at x = 3 itself)."],
  ["lim x->-1 (x^2-1)/(x+1)", "-2", "As x → −1, y approaches −2 (the function has no value at x = −1 itself)."],
  ["lim x->inf (3x^2+1)/(2x^2-x)", "1.5", "As x → +∞, y approaches 1.5."],
  ["lim x->-inf e^x", "0", "As x → −∞, y approaches 0."],
  ["lim x->4 (sqrt(x)-2)/(x-4)", "0.25", "As x → 4, y approaches 0.25 (the function has no value at x = 4 itself)."],
  ["lim x->0 (1-cos(x^2))/x^4", "0.5", "As x → 0, y approaches 0.5 (the function has no value at x = 0 itself)."],
  ["lim x->0 (sqrt(1+x^4)-1)/x^4", "0.5", "As x → 0, y approaches 0.5 (the function has no value at x = 0 itself)."],
  ["lim x->0 (cos(x^3)-1)/x^6", "-0.5", "As x → 0, y approaches −0.5 (the function has no value at x = 0 itself)."],
  ["lim x->inf x^2*(sqrt(x^4+1)-x^2)", "0.5", "As x → +∞, y approaches 0.5."],
  ["lim x->inf x^4*(1-cos(1/x^2))", "0.5", "As x → +∞, y approaches 0.5."],
  ["lim x->0 x + 0.001*tanh(x/0.0001)", "0", "As x → 0, y approaches 0."],
  ["lim x->0 1+x + 0.001*tanh(x/0.0001)", "1", "As x → 0, y approaches 1."],
  ["lim x->2 (x^2-4)/(x-2) + 0.001*exp(-abs(x-2)/0.0001)", "4.001", "As x → 2, y approaches 4.001 (the function has no value at x = 2 itself)."],
  ["lim x->0+ 1+x + (x<0.00003 ? 0.001 : 0)", "1.001", "As x → 0 from the right, y approaches 1.001."],
  ["lim x->0 1+x + 0.0001*sin(1/x)", "none", "As x → 0, the values don't settle on a number that can be read off them."],
  ["lim x->inf log(x)/sqrt(x)", "0", "As x → +∞, y approaches 0."],
  ["lim x->1000000 (x^2-1000000000000)/(x-1000000)", "2000000", "As x → 1000000, y approaches 2000000 (the function has no value at x = 1000000 itself)."],
  ["lim x->inf e^(-x/100000)", "0", "As x → +∞, y approaches 0."],
  ["lim x->0+ sqrt(x)*log(x)", "0", "As x → 0 from the right, y approaches 0."],
  ["lim x->inf log(x)^5/x", "0", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->inf x*(sqrt(x^2+1)-x)", "0.5", "As x → +∞, y approaches 0.5."],
  ["lim x->inf sqrt(x^4+x^2)-x^2", "0.5", "As x → +∞, y approaches 0.5."],
  ["lim x->inf x^2*(1-cos(1/x))", "0.5", "As x → +∞, y approaches 0.5."],
  ["lim x->inf x^2*(e^(1/x^2)-1)", "1", "As x → +∞, y approaches 1."],
  ["lim x->inf (1+1/x^2)^(x^2)", "2.7183", "As x → +∞, y approaches 2.7183."],
  ["lim x->0 (e^(x^3)-1)/x^3", "1", "As x → 0, y approaches 1 (the function has no value at x = 0 itself)."],
  ["lim x->0 log(1+x^3)/x^3", "1", "As x → 0, y approaches 1 (the function has no value at x = 0 itself)."],
  ["lim x->0 (cos(x)-1+x^2/2)/x^4", "0.0417", "As x → 0, y approaches 0.04167 (the function has no value at x = 0 itself)."],
  ["lim x->0 (e^x-1-x-x^2/2)/x^3", "0.1667", "As x → 0, y approaches 0.1667 (the function has no value at x = 0 itself)."],
  ["lim x->0 0.000000000001 + x^2", "1e-12", "As x → 0, y approaches 1e−12."],
  ["lim x->0 2 + 0.0001*sin(1/x)", "none", "As x → 0, the values don't settle on a number that can be read off them."],
  ["lim x->0 2 + x*sin(1/x)", "2", "As x → 0, y approaches 2 (the function has no value at x = 0 itself)."],
  ["lim x->0+ sqrt(x) + (x<0.0005 ? 0.01 : 0)", "0.01", "As x → 0 from the right, y approaches 0.01."],
  ["lim x->inf tanh(x)", "1", "As x → +∞, y approaches 1."],
  ["lim x->-inf tanh(x)", "-1", "As x → −∞, y approaches −1."],
  ["lim x->inf sinh(x)/cosh(x)", "1", "As x → +∞, y approaches 1."],
  ["lim x->inf cosh(x)", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->inf 1/cosh(x)", "0", "As x → +∞, y approaches 0."],
  ["lim x->0 tanh(1/x)", "-1 / 1", "As x → 0, y approaches −1 from the left and approaches 1 from the right: the two sides differ, so there is no limit."],
  ["lim x->inf sin(e^x)/x", "0 (hard)", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["a = pi; lim x->a sin(x)", "0", "As x → 3.1416, y approaches 0."],
  ["a = pi; lim x->a sin(x)/(x-a)", "-1", "As x → 3.1416, y approaches −1 (the function has no value at x = 3.1416 itself)."],
  ["a = e; lim x->a (log(x)-1)/(x-a)", "0.3679", "As x → 2.7183, y approaches 0.3679 (the function has no value at x = 2.7183 itself)."],
  ["a = sqrt(2); lim x->a (x^2-2)/(x-a)", "2.8284", "As x → 1.4142, y approaches 2.8284 (the function has no value at x = 1.4142 itself)."],
  ["lim x->10000000 floor(x)", "9999999 / 10000000", "As x → 10000000, y approaches 9999999 from the left and approaches 10000000 from the right: the two sides differ, so there is no limit."],
  ["lim x->10000000 ceil(x)", "10000000 / 10000001", "As x → 10000000, y approaches 10000000 from the left and approaches 10000001 from the right: the two sides differ, so there is no limit."],
  ["lim x->0 gamma(x+1)", "1", "As x → 0, y approaches 1."],
  ["lim x->0 erf(x)/x", "1.1284", "As x → 0, y approaches 1.1284 (the function has no value at x = 0 itself)."],
  ["lim x->inf (2x+cos(x))/(x+1)", "2", "As x → +∞, y approaches 2."],
  ["lim x->inf e^(x^2)", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->0+ e^(1/x^2)", "+inf", "As x → 0 from the right, y grows without bound (→ +∞)."],
  ["lim x->inf log(x)/x^0.3", "0 (slow)", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->inf x^200/e^x", "0", "As x → +∞, y approaches 0."],
  ["lim x->inf e^x/x^200", "+inf", "As x → +∞, y grows without bound (→ +∞)."],
  ["lim x->inf e^x/(e^x+x^100)", "1", "As x → +∞, y approaches 1."],
  ["lim x->0+ e^(-1/x)/x^50", "0", "As x → 0 from the right, y approaches 0."],
  ["lim x->inf (e^x+x^300)/e^x", "1", "As x → +∞, y approaches 1."],
  ["lim x->inf (2^x+3^x)/3^x", "1", "As x → +∞, y approaches 1."],
  ["lim x->inf (2^x+3^x)^(1/x)", "3", "As x → +∞, y approaches 3."],
  ["lim x->inf x^x/(x+1)^x", "0.3679", "As x → +∞, y approaches 0.3679."],
  ["lim x->inf sqrt(e^(2x)+e^x)-e^x", "0.5", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->inf log(cosh(x))/x", "1", "As x → +∞, y approaches 1."],
  ["lim x->inf cosh(x)^2-sinh(x)^2", "1", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->800 e^x/e^(x-1)", "2.7183", "As x → 800, y approaches 2.7183 (the function has no value at x = 800 itself)."],
  ["lim x->1000 e^x/e^1000", "1", "As x → 1000, y approaches 1 (the function has no value at x = 1000 itself)."],
  ["lim x->400 10^x/10^(x-1)", "10", "As x → 400, y approaches 10 (the function has no value at x = 400 itself)."],
  ["lim x->200 x^x/x^(x-1)", "200", "As x → 200, y approaches 200 (the function has no value at x = 200 itself)."],
  ["lim x->inf log(1+e^x)-x", "0", "As x → +∞, y approaches 0."],
  ["lim x->1000000000 floor(x)", "999999999 / 1000000000", "As x → 1000000000, y approaches 999999999 from the left and approaches 1000000000 from the right: the two sides differ, so there is no limit."],
  ["lim x->inf e^x/e^(x+1)", "0.3679", "As x → +∞, y approaches 0.3679."],
  ["lim x->inf (e^(2x)+1)/(e^(2x)-1)", "1", "As x → +∞, y approaches 1."],
  ["lim x->inf e^(x^3)", "+inf", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->inf sin(x)*x^200/e^x", "0 (guarded)", "As x → +∞, the values don't settle on a number that can be read off them."],
  ["lim x->inf (e^x+1)^2 - e^(2x) - 2e^x", "1 (needs more figures)", "As x → +∞, the values don't settle on a number that can be read off them."],
];

describe("a limit as a graph: what it says", () => {
  it.each(KNOWN)("%s (truly: %s)", (typed, _truth, says) => {
    const p = readGraph(typed);
    expect(p.graph.kind === "curve" && !!p.graph.limit).toBe(true);
    expect(p.says).toBe(says);
  });
});

describe("a limit, as it is written", () => {
  it("reads typeset limits", () => {
    expect(limitOf("$\\lim_{x \\to 2} \\frac{x^2-4}{x-2}$")).toEqual({ variable: "x", to: "2", side: null, body: "\\frac{x^2-4}{x-2}" });
    expect(limitOf("\\lim\\limits_{h\\to 0^{+}} \\frac{\\sin h}{h}")).toEqual({ variable: "h", to: "0", side: "+", body: "\\frac{\\sin h}{h}" });
    expect(limitOf("\\lim_{x \\rightarrow -\\infty} e^{x}")).toEqual({ variable: "x", to: "-\\infty", side: null, body: "e^{x}" });
    expect(limitOf("$\\lim_{x \\to \\frac{\\pi}{2}^-} \\tan x$")).toEqual({ variable: "x", to: "\\frac{\\pi}{2}", side: "-", body: "\\tan x" });
    // With what it is called, its answer, or display styling around it: still the limit.
    expect(limitOf("L = \\displaystyle\\lim_{x \\to 2} x^2 = 4")).toEqual({ variable: "x", to: "2", side: null, body: "x^2" });
  });
  it("reads typed limits", () => {
    expect(limitOf("lim x->2 (x^2 - 4)/(x - 2)")).toEqual({ variable: "x", to: "2", side: null, body: "(x^2 - 4)/(x - 2)" });
    expect(limitOf("lim_(x→0+) sin(x)/x")).toEqual({ variable: "x", to: "0", side: "+", body: "sin(x)/x" });
    expect(limitOf("limit t to inf (2t + 1)/(t - 3)")).toEqual({ variable: "t", to: "inf", side: null, body: "(2t + 1)/(t - 3)" });
    expect(limitOf("lim x->-2 x^2")).toEqual({ variable: "x", to: "-2", side: null, body: "x^2" });
    expect(limitOf("limit as x approaches 2 of x^2")).toEqual({ variable: "x", to: "2", side: null, body: "x^2" });
    expect(limitOf("lim x->(pi/2) tan(x)")).toEqual({ variable: "x", to: "pi/2", side: null, body: "tan(x)" });
  });
  it("leaves anything else alone", () => {
    for (const not of ["y = x^2", "limit", "lim x", "x -> 2", "\\lim x^2", "lim*x", "y = limit*x", "\\liminf x"]) expect(limitOf(not)).toBeNull();
  });
});

describe("what values settle on", () => {
  const closer = (f: (h: number) => number) => Array.from({ length: 20 }, (_, k) => f(0.1 * 0.6065306597 ** k));
  it("a number, an infinity, nothing, or can't tell", () => {
    expect(settles(closer((h) => 4 + h))).toBe(4);
    expect(settles(closer((h) => 10000 - 200 * h))).toBe(10000);
    expect(settles(closer((h) => Math.sqrt(h)))).toBe(0);
    expect(settles(closer((h) => 1 / h))).toBe(Infinity);
    expect(settles(closer((h) => Math.log(h)))).toBe(-Infinity);
    expect(settles(closer((h) => Math.sin(Math.PI / h)))).toBeNull();
    expect(settles(closer((h) => h ** 0.0005))).toBeNull();
    expect(settles(closer(() => NaN))).toBe("none");
    expect(settles([NaN, NaN, 1])).toBeNull();
  });
  it("from each side of a point, and far out", () => {
    expect(approaches((x) => (x * x - 4) / (x - 2), 2)).toMatchObject({ left: 4, right: 4 });
    expect(approaches((x) => 1 / x, 0)).toMatchObject({ left: -Infinity, right: Infinity });
    expect(approaches((x) => Math.abs(x) / x, 0)).toMatchObject({ left: -1, right: 1 });
    expect(approaches((x) => Math.sqrt(x), 0)).toMatchObject({ left: "none", right: 0 });
    // A continuous function, however large its values: its own value at the point, not an estimate of it.
    expect(approaches((x) => Math.exp(x), 20)).toMatchObject({ left: Math.round(Math.exp(20) * 1e4) / 1e4, right: Math.round(Math.exp(20) * 1e4) / 1e4 });
    expect(approaches((x) => x ** 3, 0)).toMatchObject({ left: 0, right: 0 });
    // A zero of the function is zero, not what rounding leaves of it.
    expect(approaches(Math.sin, Math.PI)).toMatchObject({ left: 0, right: 0 });
    // A small number added is not lost: the values head for it, not for zero.
    expect(approaches((x) => Math.sqrt(x) + 0.001, 0).right).toBe(0.001);
    expect(approaches((x) => (2 * x + 1) / (x - 3), Infinity)).toMatchObject({ left: 2, right: 2 });
  });
});

describe("a limit as a graph: what is drawn", () => {
  it("is the curve of what is inside it, with the limit typeset", () => {
    const p = readGraph("$\\lim_{x \\to 2} \\frac{x^2-4}{x-2}$");
    if (p.graph.kind !== "curve" || !p.graph.limit) throw new Error("not a limit");
    expect(p.graph.limit).toEqual({ at: 2, side: null, left: 4, right: 4 });
    expect(p.graph.f(3)).toBeCloseTo(5, 9);
    expect(p.tex).toBe("\\lim_{x \\to 2} \\frac{x^2-4}{x-2}");
    expect(readGraph("lim x->2 (x^2 - 4)/(x - 2)").tex.startsWith("\\lim_{x \\to 2} \\frac{")).toBe(true);
    expect(readGraph("lim x->0+ 1/x").tex).toBe("\\lim_{x \\to 0^{+}} \\frac{1}{x}");
  });
  it("takes values for other letters, and says what is missing", () => {
    const p = readGraph("a = 3\nlim x->inf (a*x + 1)/x");
    expect(p.says).toBe("As x → +∞, y approaches 3.");
    expect(() => readGraph("lim x->2 a*x")).toThrow(/A letter needs a value first/);
    expect(() => readGraph("\\lim_{h \\to 0} \\frac{f(x+h)-f(x)}{h}")).toThrow(/has to be written out/);
    expect(() => readGraph("lim x->b x^2")).toThrow(/isn't a number/);
    // Written as a limit in a way that isn't read: said, not drawn as something else.
    for (const unread of ["\\lim_{x \\uparrow 2} x", "\\lim_{x_0 \\to 0} x_0", "\\lim_{x \\to 0}"]) expect(() => readGraph(unread)).toThrow(/That limit can't be read/);
  });
  it("says where the values were read from, since nothing nearer (or further out) is seen", () => {
    expect(readGraph("lim x->2 x^2").basis).toBe("Read from values of the function ever closer to x = 2, to within about 10⁻⁸ of it, not proved: anything it does closer than that isn't seen.");
    expect(readGraph("lim x->inf 1/x").basis).toBe("Read from values of the function ever further out, to about x = 10⁸, not proved: anything it does beyond that isn't seen.");
    expect(readGraph("lim x->-inf e^x").basis).toContain("to about x = −10⁸");
    expect(readGraph("y = x^2").basis).toBeUndefined();
    // A function the long arithmetic doesn't have, or one it would take minutes over, is read with sixteen figures, and says so.
    expect(readGraph("lim x->0 gamma(x+1)").basis).toContain("(with a computer's usual sixteen figures");
    expect(readGraph("lim x->inf tanh(x)").says).toBe("As x → +∞, y approaches 1.");
  });
  it("takes a value given on an earlier line as what was written, not its first sixteen figures", () => {
    expect(readGraph("a = pi\nlim x->a sin(x)").says).toBe("As x → 3.1416, y approaches 0.");
    expect(readGraph("a = sqrt(2)\nlim x->a (x^2-2)/(x-a)").says).toBe("As x → 1.4142, y approaches 2.8284 (the function has no value at x = 1.4142 itself).");
  });
  it("is worked out to a hundred figures, so a difference of nearly equal numbers isn't lost to rounding", () => {
    // With sixteen figures 1 − cos(x²) is exactly 0 this close to 0, and the limit reads as 0.
    expect(readGraph("lim x->0 (1-cos(x^2))/x^4").says).toBe("As x → 0, y approaches 0.5 (the function has no value at x = 0 itself).");
    // The library's own allowance for "equal" doesn't make a point this close to 2 into 2.
    expect(readGraph("lim x->2 floor(x)").says).toBe("As x → 2, y approaches 1 from the left and approaches 2 from the right: the two sides differ, so there is no limit.");
    expect(readGraph("lim x->1 x==1 ? 5 : 2x").says).toBe("As x → 1, y approaches 2.");
  });
  it("reads bars as an absolute value, also after a function", () => {
    expect(readGraph("y = \\ln|x|").graph.kind).toBe("curve");
    expect(readGraph("y = sin|x|").graph.kind).toBe("curve");
    expect(readGraph("|x| + |y| = 1").graph.kind).toBe("implicit2");
    const g = readGraph("y = 2|x - 1|").graph;
    if (g.kind === "curve") expect(g.f(-2)).toBe(6);
  });
});

describe("which of two fast-growing terms wins, written as a difference", () => {
  // The values pass what a number can hold long before the reading ends; their sign there is what counts, whatever
  // the smaller values before them did (2^x − x^100 is below zero until x is about a thousand).
  it.each([
    ["lim x->inf 2^x - x^100", "+∞"],
    ["lim x->inf e^x - x^200", "+∞"],
    ["lim x->inf x^200 - e^x", "−∞"],
    ["lim x->inf x^x - e^(5x)", "+∞"],
    ["lim x->inf e^(5x) - x^x", "−∞"],
    ["lim x->inf x^3 - 2^x", "−∞"],
  ])("%s grows without bound (→ %s)", (typed, way) => {
    expect(readGraph(typed).says).toBe(`As x → +∞, y grows without bound (→ ${way}).`);
  });
  it("says nothing when the huge values go both ways", () => {
    expect(readGraph("lim x->inf e^x*sin(x)").says).toBe("As x → +∞, the values don't settle on a number that can be read off them.");
  });
});
