/**
 * Asks a running site to expire its public trail cache.
 *
 * Scripts save trails through Payload's Local API, outside the site's Next
 * server, so those saves cannot expire the cache that serves the public
 * sidebar's distance and climbing. Without this a deployment keeps showing the
 * old numbers for up to a day after a backfill or seed.
 *
 *   pnpm cache:expire-trails -- --site-url=https://www.ridebend.org
 *
 * It signs in to that site as an admin, calls
 * `POST /api/trails/expire-public-cache`, and signs out again. Credentials come
 * from PAYLOAD_ADMIN_EMAIL and PAYLOAD_ADMIN_PASSWORD, or are asked for when
 * run in a terminal. `pnpm backfill:elevation -- --site-url=...` calls the same
 * function when it finishes.
 */
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

interface AdminCredentials {
  email: string;
  password: string;
}

export async function expirePublicTrailCache(
  siteUrl: string,
  credentials?: AdminCredentials,
): Promise<{ message: string; ok: boolean }> {
  const origin = new URL(siteUrl).origin;
  try {
    const { email, password } = credentials ?? (await adminCredentials(origin));
    const login = await fetch(`${origin}/api/users/login`, {
      body: JSON.stringify({ email, password }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    const token = login.ok
      ? ((await login.json()) as { token?: unknown }).token
      : undefined;
    if (typeof token !== 'string') {
      return {
        message: `${origin} refused the admin sign-in (HTTP ${login.status}); the public trail cache was not expired.`,
        ok: false,
      };
    }

    // Use the origin the sign-in ended up on. Apex domains redirect to www,
    // and fetch drops Authorization when it follows a cross-origin redirect,
    // so calls sent to the apex would arrive signed out.
    const siteOrigin = new URL(login.url).origin;
    const authorization = { authorization: `JWT ${token}` };
    try {
      const response = await fetch(
        `${siteOrigin}/api/trails/expire-public-cache`,
        { headers: authorization, method: 'POST' },
      );
      return response.ok
        ? {
            message: `Expired the public trail cache at ${siteOrigin}.`,
            ok: true,
          }
        : {
            message: `${siteOrigin} refused to expire the public trail cache (HTTP ${response.status}).`,
            ok: false,
          };
    } finally {
      // Signing in opens a session on the account; don't leave it behind.
      await fetch(`${siteOrigin}/api/users/logout`, {
        headers: authorization,
        method: 'POST',
      }).catch(() => undefined);
    }
  } catch (error) {
    return {
      message: `Could not expire the public trail cache at ${origin}: ${error instanceof Error ? error.message : String(error)}`,
      ok: false,
    };
  }
}

/** Reads `--site-url=<url>`, rejecting anything that is not an http(s) URL. */
export function parseSiteUrl(argv: string[]): string | null {
  const value = argv.find((arg) => arg.startsWith('--site-url='))?.slice(11);
  if (value === undefined) {
    return null;
  }
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new Error(`--site-url must be an http(s) URL, not "${value}".`);
  }
  return url.origin;
}

/**
 * Admin credentials from PAYLOAD_ADMIN_EMAIL / PAYLOAD_ADMIN_PASSWORD, or asked
 * for in the terminal. Throws when neither is possible.
 */
export async function adminCredentials(
  siteUrl: string,
): Promise<AdminCredentials> {
  const origin = new URL(siteUrl).origin;
  const email = process.env.PAYLOAD_ADMIN_EMAIL;
  const password = process.env.PAYLOAD_ADMIN_PASSWORD;
  if (email && password) {
    return { email, password };
  }
  if (!process.stdin.isTTY) {
    throw new Error(
      'set PAYLOAD_ADMIN_EMAIL and PAYLOAD_ADMIN_PASSWORD, or run in a terminal to be asked.',
    );
  }

  console.info(`Sign in to ${origin} as an admin to expire its trail cache.`);
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const typedEmail = email ?? (await prompt.question('Email: '));
  prompt.close();
  return { email: typedEmail, password: password ?? (await askHidden()) };
}

/** Reads a line from the terminal without echoing it. */
function askHidden(): Promise<string> {
  const { stdin, stdout } = process;
  stdout.write('Password: ');
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');

  return new Promise((resolve, reject) => {
    let typed = '';
    let isSettled = false;
    const finish = (error?: Error) => {
      if (isSettled) return;
      isSettled = true;
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdin.off('end', onClose);
      stdin.off('close', onClose);
      stdout.write('\n');
      if (error) reject(error);
      else resolve(typed);
    };
    const onClose = () => finish(new Error('input closed before a password'));
    const onData = (chunk: string) => {
      for (const character of chunk) {
        if (character === '\r' || character === '\n') return finish();
        // Ctrl-C and Ctrl-D cancel rather than becoming part of the password.
        if (character === '\u0003' || character === '\u0004') {
          return finish(new Error('cancelled'));
        }
        if (character === '\u007f' || character === '\b') {
          typed = typed.slice(0, -1);
        } else {
          typed += character;
        }
      }
    };
    stdin.on('data', onData);
    stdin.once('end', onClose);
    stdin.once('close', onClose);
  });
}

async function main() {
  const siteUrl = parseSiteUrl(process.argv.slice(2));
  if (!siteUrl) {
    throw new Error('Pass --site-url=<the deployment to expire>.');
  }
  const result = await expirePublicTrailCache(siteUrl);
  console.info(result.message);
  process.exit(result.ok ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
