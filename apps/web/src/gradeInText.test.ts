import { describe, expect, it } from "vitest";
import { gradeInText } from "./gradeInText.ts";

describe("the grade a goal's words name", () => {
  it("reads a grade written as people write it", () => {
    expect(gradeInText("I want a course 7th grade math course my 7th grader could take on their own. It should flow the common core standards for 7th grade math.")).toBe("7");
    expect(gradeInText("Fractions for my second grader")).toBe("2");
    expect(gradeInText("Grade 4 multiplication")).toBe("4");
    expect(gradeInText("grade-11 chemistry")).toBe("11");
    expect(gradeInText("1st-grade reading")).toBe("1");
    expect(gradeInText("Counting for a kindergartner")).toBe("K");
    expect(gradeInText("Kindergarten shapes")).toBe("K");
    expect(gradeInText("Twelfth grade calculus")).toBe("12");
    expect(gradeInText("help my 3rd graders with place value")).toBe("3");
    expect(gradeInText("Grade 7 Common Core math")).toBe("7");
    expect(gradeInText("Math for grade 5")).toBe("5");
    expect(gradeInText("pass my 10th grade finals")).toBe("10");
    expect(gradeInText("7th  grade   science")).toBe("7");
  });

  it("takes none when no one grade is named", () => {
    for (const text of ["", "Linear algebra", "Pass this Electricity and Magnetism course", "Get a grade of 90 in calculus", "Improve my grades", "13th grade", "0th grade", "grade 2 to grade 4 fractions", "from 6th grade to 8th grade math", "upgrade 7 servers", "A grade A paper", "7th graders vs kindergarten",
      // A mark or a level, not a school grade.
      "get a grade 9 in GCSE maths", "Get a grade 4 or above in GCSE English", "ABRSM grade 5 piano", "raise my grade 10 points", "improve my grade 5%", "grade 7.5 GPA",
      // Several grades.
      "grade 7 and 8", "grade 6-8 science", "from grade 2-4", "7th and 8th grade math", "2nd through 4th grade", "11th grade → 12th", "grades 6-8", "K-12 math", "seventh and eighth grade science",
      // Someone's job, or before kindergarten.
      "I teach 5th grade and want to learn Python", "first-grade teacher certification", "pre-kindergarten letters",
    ]) expect(gradeInText(text), text).toBeNull();
  });
});
