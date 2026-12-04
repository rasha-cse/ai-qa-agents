import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";

/**
 * Launch Chromium. Uses Playwright's own browser when installed
 * (`npx playwright install chromium`); otherwise falls back to
 * CHROMIUM_PATH or a pre-installed /opt/pw-browsers/chromium.
 */
export async function launchBrowser(headless = true): Promise<Browser> {
  try {
    return await chromium.launch({ headless });
  } catch (error) {
    const candidates = [process.env.CHROMIUM_PATH, "/opt/pw-browsers/chromium"].filter(
      (p): p is string => Boolean(p && existsSync(p)),
    );
    for (const executablePath of candidates) {
      try {
        return await chromium.launch({ headless, executablePath, args: ["--no-sandbox"] });
      } catch {
        /* try next */
      }
    }
    throw new Error(
      `Could not launch Chromium. Run \`npx playwright install chromium\` or set CHROMIUM_PATH.\n${String(error)}`,
    );
  }
}
