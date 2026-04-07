import puppeteer, { Browser, Page, connect } from 'puppeteer';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';

export interface MeetBotOptions {
  meetUrl: string;
  /** If set, connect to an existing Chrome instance at this URL (e.g. http://localhost:9222) */
  connectUrl?: string;
  chromiumPath?: string;
  agentName?: string;
  enableVideo?: boolean;
  enableMic?: boolean;
  headless?: boolean;
  profileDir?: string;
  /** Path to an existing Chrome user data dir (e.g. ~/Library/Application Support/Google/Chrome) */
  chromeUserDataDir?: string;
  /** Profile directory name inside chromeUserDataDir (e.g. 'Profile 3') */
  chromeProfileDir?: string;
  /** Google account email — used for automatic sign-in if not already logged in */
  googleEmail?: string;
  /** Google account password */
  googlePassword?: string;
  debug?: boolean;
}

const log = (debug: boolean, ...args: unknown[]) => {
  if (debug) console.log('[MeetBot]', ...args);
};

/**
 * Resolves the path to a Chromium binary.
 * Checks CHROMIUM_PATH env, then common install locations.
 */
function findChromium(override?: string): string {
  if (override) return override;
  if (process.env['CHROMIUM_PATH']) return process.env['CHROMIUM_PATH'];

  const candidates: string[] = [
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  // Fall back to puppeteer bundled chromium
  return '';
}

/**
 * MeetBot controls a Chromium instance via Puppeteer to join a Google Meet.
 */
export class MeetBot {
  private opts: Required<MeetBotOptions>;
  private browser: Browser | null = null;
  private page: Page | null = null;

  constructor(opts: MeetBotOptions) {
    this.opts = {
      connectUrl: '',
      chromiumPath: '',
      agentName: 'Speaky',
      enableVideo: false,
      enableMic: true,
      headless: false,
      profileDir: path.join(process.cwd(), 'bot-profile'),
      chromeUserDataDir: '',
      chromeProfileDir: 'Default',
      googleEmail: '',
      googlePassword: '',
      debug: false,
      ...opts,
    };
  }

  /**
   * Launch Chromium, navigate to Google Meet, and join the call.
   */
  async join(): Promise<Page> {
    const { meetUrl, connectUrl, agentName, enableVideo, headless, profileDir,
            chromeUserDataDir, chromeProfileDir, debug } = this.opts;

    if (connectUrl) {
      // ── Connect to an already-running Chrome instance ──────────────────────
      log(debug, `Connecting to existing Chrome at ${connectUrl}`);
      this.browser = await puppeteer.connect({
        browserURL: connectUrl,
        defaultViewport: null,
      });

      this.page = await this.browser.newPage();
    } else {
      // ── Launch a new Chrome instance ────────────────────────────────────────
      const execPath = findChromium(this.opts.chromiumPath);

      // If a real Chrome profile dir is provided, use it so the bot is signed in.
      // Otherwise fall back to the isolated bot-profile dir.
      const userDataDir = chromeUserDataDir || profileDir;
      log(debug, `Launching Chromium${execPath ? ` at ${execPath}` : ' (bundled)'}`);
      log(debug, `User data dir: ${userDataDir}`);
      if (chromeUserDataDir) {
        log(debug, `Chrome profile: ${chromeProfileDir}`);
      }

      const chromiumArgs = [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-infobars',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
        '--use-fake-ui-for-media-stream',        // auto-accept mic/cam permission dialogs
        '--allow-running-insecure-content',
        '--autoplay-policy=no-user-gesture-required',
        `--user-data-dir=${userDataDir}`,
        '--start-maximized',
      ];

      // Add profile directory flag only when using real Chrome profile
      if (chromeUserDataDir && chromeProfileDir) {
        chromiumArgs.push(`--profile-directory=${chromeProfileDir}`);
      }

      this.browser = await puppeteer.launch({
        headless: headless,
        executablePath: execPath || undefined,
        args: chromiumArgs,
        defaultViewport: { width: 1280, height: 720 },
        ignoreDefaultArgs: ['--mute-audio'],
      });

      this.page = await this.browser.newPage();

      // Grant permissions only when we launched the browser ourselves
      const context = this.browser.defaultBrowserContext();
      await context.overridePermissions('https://meet.google.com', [
        'microphone',
        'camera',
        'notifications',
        'clipboard-read',
        'clipboard-write',
      ]);
    }

    const page = this.page;

    // Only set user-agent when we launched the browser ourselves
    if (!connectUrl) {
      await page.setUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      );
    }

    // Sign in if credentials provided (skips if already signed in)
    await this.ensureSignedIn(page);

    log(debug, `Navigating to ${meetUrl}`);
    await page.goto(meetUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });

    // Wait for Meet SPA to render
    await this.sleep(4000);
    const pageText = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
    const pageUrl = page.url();

    log(debug, `Current URL: ${pageUrl}`);
    log(debug, `Page text snippet: ${pageText.slice(0, 300).replace(/\n/g, ' ')}`);

    // Detect hard-fail pages (meeting ended / truly blocked)
    if (pageText.includes('Return to home screen')) {
      throw new Error(
        '❌ Google Meet rejected: "You can\'t join this video call".\n' +
        '   → The meeting has ended or the bot was denied. Create a new meeting.',
      );
    }

    // If redirected to sign-in mid-flow, try to sign in then retry
    if (pageUrl.includes('accounts.google.com')) {
      log(debug, 'Redirected to sign-in — attempting to sign in...');
      await this.ensureSignedIn(page);
      await page.goto(meetUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await this.sleep(3000);
    }


    await this.handlePreJoinScreen(page);
    await this.joinCall(page);

    log(debug, 'Joined the meeting!');
    return page;
  }

  /**
   * Handle the pre-join screen: enter name, disable cam/mic.
   */
  private async handlePreJoinScreen(page: Page): Promise<void> {
    const { agentName, enableVideo, debug } = this.opts;

    // Wait for the pre-join page to load — Meet is a heavy SPA
    await page.waitForNetworkIdle({ idleTime: 2000, timeout: 15_000 }).catch(() => null);
    await this.sleep(2000);

    // Disable camera if not wanted
    if (!enableVideo) {
      await this.clickButtonIfPresent(page, [
        '[data-promo-anchor-id="haaz"]',          // cam toggle
        '[aria-label*="camera"]',
        '[aria-label*="Camera"]',
        'button[data-tooltip*="camera"]',
      ]);
      log(debug, 'Camera disabled');
      await this.sleep(500);
    }

    // Disable mic by default (we control the virtual mic separately)
    await this.clickButtonIfPresent(page, [
      '[data-promo-anchor-id="mute"]',
      '[aria-label*="microphone"]',
      '[aria-label*="Microphone"]',
      'button[data-tooltip*="microphone"]',
    ]);
    log(debug, 'Mic toggled');
    await this.sleep(500);

    // Enter display name if prompted
    try {
      const nameInput = await page.waitForSelector(
        'input[aria-label="Your name"], input[placeholder="Your name"], input[placeholder*="name"], input[aria-label*="name"], input[data-initial-value]',
        { timeout: 5000 },
      );
      if (nameInput) {
        await nameInput.click({ clickCount: 3 });
        await nameInput.type(agentName, { delay: 60 });
        log(debug, `Set display name: ${agentName}`);
        await this.sleep(500);
      }
    } catch {
      log(debug, 'No name input found — skipping');
    }
  }

  /**
   * Click the "Join now" button to enter the meeting.
   */
  private async joinCall(page: Page): Promise<void> {
    const { debug } = this.opts;

    // Settle after name entry
    await this.sleep(1000);

    // All known join button selectors — race them in parallel
    const joinSelectors = [
      'button[data-promo-anchor-id="join-button"]',
      '[jsname="Qx7uuf"]',
      'button[jscontroller="soHxf"]',
      '[aria-label="Join now"]',
      '[aria-label="Ask to join"]',
      'button.UywwFc-LgbsSe',
      '.uArJ5e.UQuaGc.Y5sE8d.uyXBBb.xKiqt',
    ];

    // Race all selectors simultaneously — first one wins within 10s total
    const combinedSelector = joinSelectors.join(', ');
    let joinBtn = await page.waitForSelector(combinedSelector, { timeout: 10_000 }).catch(() => null);

    if (joinBtn) {
      log(debug, 'Found join button via combined selector');
      // Scroll into view first, then try native click; fall back to JS click
      await joinBtn.scrollIntoView();
      await this.sleep(300);
      try {
        await joinBtn.click();
      } catch {
        // Native click failed (off-screen/obscured) — use JS click
        await page.evaluate((el) => (el as HTMLElement).click(), joinBtn);
      }
      await this.sleep(3000);
      return;
    }

    // Fallback: text-content search via evaluate
    let clicked = false;
    try {
      clicked = await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        const btn = buttons.find(
          (b) =>
            b.textContent?.trim().toLowerCase() === 'join now' ||
            b.textContent?.trim().toLowerCase() === 'ask to join',
        );
        if (btn) { (btn as HTMLButtonElement).click(); return true; }
        return false;
      });
    } catch (e: any) {
      // Save a debug screenshot so we can see what Meet is showing
      const screenshotPath = `meet-debug-${Date.now()}.png`;
      await page.screenshot({ path: screenshotPath }).catch(() => null);
      const url = page.url();
      throw new Error(
        `Frame detached during join (URL: ${url}).\n` +
        `A debug screenshot was saved to: ${screenshotPath}\n` +
        `Check it to see what Meet is showing.`,
      );
    }

    if (!clicked) {
      // Save a debug screenshot to help diagnose
      const screenshotPath = `meet-debug-${Date.now()}.png`;
      await page.screenshot({ path: screenshotPath }).catch(() => null);
      throw new Error(
        `Could not find any Join Now / Ask to join button.\n` +
        `A debug screenshot was saved to: ${screenshotPath}`,
      );
    }

    log(debug, 'Clicked join button via text search');
    await this.sleep(3000);
  }

  /**
   * Dismiss any "You're all set" or waiting room prompts.
   */
  async dismissPrompts(): Promise<void> {
    const { page } = this;
    if (!page) return;

    await this.clickButtonIfPresent(page, [
      '[aria-label="Got it"]',
      '[aria-label="Dismiss"]',
      'button:has-text("Got it")',
    ]);
  }

  /**
   * Mute / unmute the microphone in the meeting UI.
   */
  async setMicMuted(muted: boolean): Promise<void> {
    const { page } = this;
    if (!page) return;

    // Check current state
    const isMuted = await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        '[data-is-muted], [aria-label*="microphone"]',
      );
      if (!btn) return null;
      return (
        btn.getAttribute('data-is-muted') === 'true' ||
        btn.getAttribute('aria-label')?.toLowerCase().includes('unmute')
      );
    });

    if (isMuted === muted) return; // already in desired state

    await this.clickButtonIfPresent(page, [
      '[data-promo-anchor-id="mute"]',
      '[aria-label*="microphone"]',
      '[aria-label*="Microphone"]',
    ]);
  }

  /**
   * Leave the meeting and close the browser.
   */
  async leave(): Promise<void> {
    try {
      if (this.page) {
        await this.clickButtonIfPresent(this.page, [
          '[aria-label="Leave call"]',
          '[data-tooltip="Leave call"]',
          'button[jsname="CQylAd"]',
        ]);
        await this.sleep(1000);
      }
    } catch {
      // Ignore
    } finally {
      await this.browser?.close();
      this.browser = null;
      this.page = null;
    }
  }

  get browserPage(): Page | null {
    return this.page;
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Ensure the browser is signed into Google before joining a meeting.
   * - If session cookies are valid → skips immediately (no navigation to sign-in)
   * - If not signed in → pre-fills email and waits up to 60s for Touch ID / passkey
   */
  private async ensureSignedIn(page: Page): Promise<void> {
    const { googleEmail, debug } = this.opts;

    // ── Check current sign-in state via myaccount.google.com ────────────────
    // This respects existing cookies without forcing a re-auth.
    log(debug, 'Checking Google sign-in state via myaccount.google.com...');
    await page.goto('https://myaccount.google.com', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    await this.sleep(2000);

    const afterUrl = page.url();

    // Already signed in — myaccount stays on myaccount.google.com
    if (afterUrl.includes('myaccount.google.com')) {
      log(debug, '✅ Already signed into Google — skipping sign-in');
      return;
    }

    // Not signed in — show sign-in page and wait for passkey (Touch ID)
    console.log('\n[MeetBot] ⚠️  Not signed in. Starting sign-in flow...');

    if (!googleEmail) {
      console.log('[MeetBot] No GOOGLE_EMAIL set — joining as guest.');
      return;
    }

    // Navigate to Google sign-in
    await page.goto('https://accounts.google.com/signin/v2/identifier?service=hangouts', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    await this.sleep(1500);

    // Pre-fill email
    try {
      const emailInput = await page.waitForSelector(
        'input[type="email"], input[id="identifierId"]',
        { timeout: 8_000 },
      );
      if (emailInput) {
        await emailInput.click({ clickCount: 3 });
        await emailInput.type(googleEmail, { delay: 60 });
        log(debug, `Typed email: ${googleEmail}`);
        await this.sleep(500);
      }
    } catch {
      log(debug, 'Email input not found — may already be on passkey step');
    }

    // Click Next to reveal passkey / Touch ID prompt
    await this.clickButtonIfPresent(page, ['#identifierNext', 'button[jsname="LgbsSe"]']);
    await this.sleep(1500);

    // ── Wait for user to complete Touch ID / passkey (up to 60s) ────────────
    console.log('[MeetBot] 🔐 Passkey required — please use Touch ID in the Chrome window.');
    console.log('[MeetBot]    Waiting up to 60 seconds...');

    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const url = page.url();
      if (
        url.includes('myaccount.google.com') ||
        url.includes('meet.google.com') ||
        (!url.includes('accounts.google.com') && !url.includes('signin'))
      ) {
        console.log('[MeetBot] ✅ Sign-in complete!');
        return;
      }
      await this.sleep(1000);
    }

    console.log('[MeetBot] ⚠️  Sign-in timeout — proceeding anyway (may join as guest).');
  }

  private async clickButtonIfPresent(
    page: Page,
    selectors: string[],
  ): Promise<boolean> {
    for (const sel of selectors) {
      try {
        const el = await page.$(sel);
        if (el) {
          await el.click();
          return true;
        }
      } catch {
        // continue
      }
    }
    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }
}

export default MeetBot;
