import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The server cannot read the locale cookie while rendering the settings page, so
// it renders "en". Reading the cookie in a useState initializer makes the
// client's first render differ for every non-English user, and React reports a
// hydration mismatch. The first client render must start from "en" (the server's
// value) and only pick up the stored preference in an effect after hydration.
const PAGE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src/app/(dashboard)/dashboard/profile/page.js",
);

describe("profile page locale hydration", () => {
  const src = fs.readFileSync(PAGE, "utf8");

  it("does not read the locale cookie in a useState initializer", () => {
    expect(src).not.toMatch(/useState\(\s*\(\)\s*=>\s*getLocaleFromCookie\(\)\s*\)/);
    expect(src).not.toMatch(/useState\(\s*getLocaleFromCookie\b/);
  });

  it("starts from 'en' and reads the stored preference in an effect", () => {
    expect(src).toMatch(/useState\(\s*"en"\s*\)/);
    expect(src).toMatch(/useEffect\(\s*\(\)\s*=>\s*\{\s*setLocale\(getPreferredLocale\(\)\)/);
  });
});
