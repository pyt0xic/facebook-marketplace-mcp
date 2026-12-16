import crypto from "node:crypto";
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import Database from "better-sqlite3";
import type { FacebookCookie } from "./types.js";

export type Browser = "chrome" | "firefox";
export type BrowserSetting = Browser | "auto";

const CHROME_SALT = "saltysalt";
const CHROME_ITERATIONS = 1003;
const CHROME_KEY_LENGTH = 16;
const CHROME_IV = Buffer.alloc(16, " ");

function getChromePassword(): string {
  try {
    return execSync(
      'security find-generic-password -w -s "Chrome Safe Storage" -a "Chrome"',
      { stdio: ["pipe", "pipe", "pipe"] }
    )
      .toString()
      .trim();
  } catch {
    throw new Error(
      "Failed to get Chrome password from Keychain. " +
        "Make sure Chrome is installed and you approve the Keychain prompt."
    );
  }
}

function deriveChromeKey(password: string): Buffer {
  return crypto.pbkdf2Sync(
    password,
    CHROME_SALT,
    CHROME_ITERATIONS,
    CHROME_KEY_LENGTH,
    "sha1"
  );
}

function decryptCookieValue(encrypted: Buffer, key: Buffer): string {
  if (encrypted.length === 0) return "";

  // Check for v10 prefix (macOS Chrome encryption)
  const prefix = encrypted.slice(0, 3).toString("ascii");
  if (prefix !== "v10") {
    // Not encrypted or unknown format
    return encrypted.toString("utf8");
  }

  const data = encrypted.slice(3);
  const decipher = crypto.createDecipheriv("aes-128-cbc", key, CHROME_IV);
  decipher.setAutoPadding(false);

  let decoded = Buffer.concat([decipher.update(data), decipher.final()]);

  // Remove PKCS7 padding
  const padding = decoded[decoded.length - 1];
  if (padding && padding > 0 && padding <= 16) {
    decoded = decoded.slice(0, decoded.length - padding);
  }

  // Chrome prepends a 32-byte header to cookie values before encrypting.
  // Skip it to get the actual value.
  if (decoded.length > 32) {
    decoded = decoded.slice(32);
  }

  return decoded.toString("utf8");
}

function getCookieDbPath(profile = "Default"): string {
  return path.join(
    os.homedir(),
    "Library/Application Support/Google/Chrome",
    profile,
    "Cookies"
  );
}

export function extractChromeCookies(
  domain: string,
  profile = "Default"
): FacebookCookie[] {
  const cookiePath = getCookieDbPath(profile);

  // Chrome locks the DB while running — copy it first
  const tmpPath = path.join(os.tmpdir(), `chrome_cookies_${Date.now()}`);
  try {
    execSync(`cp "${cookiePath}" "${tmpPath}"`, {
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch {
    throw new Error(
      `Failed to copy Chrome cookie DB from ${cookiePath}. ` +
        "Make sure Chrome is installed and the profile exists."
    );
  }

  const password = getChromePassword();
  const key = deriveChromeKey(password);

  let db: Database.Database;
  try {
    db = new Database(tmpPath, { readonly: true });
  } catch {
    throw new Error(`Failed to open cookie database at ${tmpPath}`);
  }

  try {
    const rows = db
      .prepare(
        `SELECT host_key, name, value, encrypted_value, path, expires_utc,
                is_secure, is_httponly
         FROM cookies
         WHERE host_key LIKE ?`
      )
      .all(`%${domain}`) as Array<{
      host_key: string;
      name: string;
      value: string;
      encrypted_value: Buffer;
      path: string;
      expires_utc: number;
      is_secure: number;
      is_httponly: number;
    }>;

    return rows.map((row) => {
      let value = row.value;
      if (
        !value &&
        row.encrypted_value &&
        row.encrypted_value.length > 0
      ) {
        value = decryptCookieValue(row.encrypted_value, key);
      }
      return {
        host: row.host_key,
        name: row.name,
        value,
        path: row.path,
        expires: row.expires_utc,
        secure: !!row.is_secure,
        httpOnly: !!row.is_httponly,
      };
    });
  } finally {
    db.close();
    try {
      execSync(`rm -f "${tmpPath}"`, { stdio: ["pipe", "pipe", "pipe"] });
    } catch {
      // cleanup failure is non-fatal
    }
  }
}

// ---------------------------------------------------------------------------
// Firefox
// ---------------------------------------------------------------------------

const FIREFOX_ROOT = path.join(
  os.homedir(),
  "Library/Application Support/Firefox"
);

interface IniSection {
  name: string;
  values: Record<string, string>;
}

function parseIni(text: string): IniSection[] {
  const sections: IniSection[] = [];
  let current: IniSection | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const header = line.match(/^\[(.+)\]$/);
    if (header) {
      current = { name: header[1], values: {} };
      sections.push(current);
      continue;
    }
    const eq = line.indexOf("=");
    if (current && eq > 0) {
      current.values[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
  }
  return sections;
}

function resolveIniPath(values: Record<string, string>): string {
  const p = values.Path ?? values.Default ?? "";
  // Install sections use Default= with a relative path
  const isRelative = values.IsRelative !== "0";
  return isRelative ? path.join(FIREFOX_ROOT, p) : p;
}

/**
 * Resolve a Firefox profile directory.
 *
 * `profile` may be:
 *  - undefined: the profile Firefox launches by default
 *  - an absolute path to a profile directory
 *  - a profile name from profiles.ini (e.g. "default-release")
 *  - a profile directory name (e.g. "abcd1234.default-release")
 */
export function getFirefoxProfileDir(profile?: string): string {
  if (profile && path.isAbsolute(profile)) return profile;

  const iniPath = path.join(FIREFOX_ROOT, "profiles.ini");
  let sections: IniSection[];
  try {
    sections = parseIni(fs.readFileSync(iniPath, "utf8"));
  } catch {
    throw new Error(
      `Failed to read ${iniPath}. Make sure Firefox is installed and has been run at least once.`
    );
  }

  const profiles = sections.filter((s) => s.name.startsWith("Profile"));

  if (profile) {
    const match = profiles.find(
      (s) =>
        s.values.Name === profile ||
        s.values.Path === profile ||
        path.basename(s.values.Path ?? "") === profile
    );
    if (match) return resolveIniPath(match.values);

    const direct = path.join(FIREFOX_ROOT, "Profiles", profile);
    if (fs.existsSync(direct)) return direct;

    const names = profiles.map((s) => s.values.Name).filter(Boolean);
    throw new Error(
      `Firefox profile "${profile}" not found. Available profiles: ${names.join(", ")}`
    );
  }

  // The [Install...] section holds the profile this Firefox install actually
  // uses; Default=1 on a [Profile] section is the legacy fallback.
  const install = sections.find(
    (s) => s.name.startsWith("Install") && s.values.Default
  );
  if (install) {
    return path.join(FIREFOX_ROOT, install.values.Default);
  }
  const def = profiles.find((s) => s.values.Default === "1") ?? profiles[0];
  if (!def) {
    throw new Error(`No Firefox profiles found in ${iniPath}.`);
  }
  return resolveIniPath(def.values);
}

/** Decompress a raw LZ4 block (no frame header). */
function lz4BlockDecompress(src: Buffer, size: number): Buffer {
  const out = Buffer.alloc(size);
  let i = 0;
  let o = 0;
  while (i < src.length) {
    const token = src[i++];
    let litLen = token >> 4;
    if (litLen === 15) {
      let b: number;
      do {
        b = src[i++];
        litLen += b;
      } while (b === 255);
    }
    src.copy(out, o, i, i + litLen);
    i += litLen;
    o += litLen;
    if (i >= src.length) break; // last sequence has literals only

    const offset = src[i] | (src[i + 1] << 8);
    i += 2;
    let matchLen = token & 15;
    if (matchLen === 15) {
      let b: number;
      do {
        b = src[i++];
        matchLen += b;
      } while (b === 255);
    }
    matchLen += 4;
    // Byte-by-byte copy: matches may overlap their own output
    for (let k = 0; k < matchLen; k++) out[o + k] = out[o - offset + k];
    o += matchLen;
  }
  return out.subarray(0, o);
}

/**
 * Session-only cookies (no expiry) are not written to cookies.sqlite; Firefox
 * keeps them in its session store, a "mozlz4" file (magic + size + LZ4 block).
 */
function readFirefoxSessionCookies(
  profileDir: string,
  domain: string
): FacebookCookie[] {
  const candidates = [
    path.join(profileDir, "sessionstore-backups", "recovery.jsonlz4"),
    path.join(profileDir, "sessionstore.jsonlz4"),
  ];
  const file = candidates.find((f) => fs.existsSync(f));
  if (!file) return [];

  try {
    const buf = fs.readFileSync(file);
    if (buf.subarray(0, 8).toString("binary") !== "mozLz40\0") return [];
    const json = JSON.parse(
      lz4BlockDecompress(buf.subarray(12), buf.readUInt32LE(8)).toString("utf8")
    ) as {
      cookies?: Array<{
        host?: string;
        name?: string;
        value?: string;
        path?: string;
        secure?: boolean;
        httponly?: boolean;
      }>;
    };
    return (json.cookies ?? [])
      .filter((c) => c.host?.endsWith(domain) && c.name)
      .map((c) => ({
        host: c.host!,
        name: c.name!,
        value: c.value ?? "",
        path: c.path ?? "/",
        expires: 0,
        secure: !!c.secure,
        httpOnly: !!c.httponly,
      }));
  } catch {
    // Session store is best-effort; persistent cookies are what matter most
    return [];
  }
}

export function extractFirefoxCookies(
  domain: string,
  profile?: string
): FacebookCookie[] {
  const profileDir = getFirefoxProfileDir(profile);
  const cookiePath = path.join(profileDir, "cookies.sqlite");

  if (!fs.existsSync(cookiePath)) {
    throw new Error(
      `No Firefox cookie DB at ${cookiePath}. Check FIREFOX_PROFILE.`
    );
  }

  // Firefox locks the DB and keeps recent writes in the WAL file — copy both.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "firefox_cookies_"));
  const tmpPath = path.join(tmpDir, "cookies.sqlite");
  try {
    fs.copyFileSync(cookiePath, tmpPath);
    if (fs.existsSync(`${cookiePath}-wal`)) {
      fs.copyFileSync(`${cookiePath}-wal`, `${tmpPath}-wal`);
    }
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(
      `Failed to copy Firefox cookie DB from ${cookiePath}: ${(err as Error).message}`
    );
  }

  let db: Database.Database | undefined;
  try {
    // Not readonly: SQLite needs to write the -shm file to read the WAL copy.
    db = new Database(tmpPath);
    const rows = db
      .prepare(
        `SELECT host, name, value, path, expiry, isSecure, isHttpOnly
         FROM moz_cookies
         WHERE host LIKE ?`
      )
      .all(`%${domain}`) as Array<{
      host: string;
      name: string;
      value: string;
      path: string;
      expiry: number;
      isSecure: number;
      isHttpOnly: number;
    }>;

    const persistent: FacebookCookie[] = rows.map((row) => ({
      host: row.host,
      name: row.name,
      value: row.value,
      path: row.path,
      expires: row.expiry,
      secure: !!row.isSecure,
      httpOnly: !!row.isHttpOnly,
    }));

    const seen = new Set(persistent.map((c) => `${c.host}|${c.path}|${c.name}`));
    const session = readFirefoxSessionCookies(profileDir, domain).filter(
      (c) => !seen.has(`${c.host}|${c.path}|${c.name}`)
    );

    return [...persistent, ...session];
  } finally {
    db?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Browser selection
// ---------------------------------------------------------------------------

export function extractBrowserCookies(
  browser: BrowserSetting,
  domain: string,
  profiles: { chrome?: string; firefox?: string } = {}
): { browser: Browser; cookies: FacebookCookie[] } {
  const extract = (b: Browser): FacebookCookie[] =>
    b === "chrome"
      ? extractChromeCookies(domain, profiles.chrome ?? "Default")
      : extractFirefoxCookies(domain, profiles.firefox);

  if (browser !== "auto") {
    return { browser, cookies: extract(browser) };
  }

  // Auto: use the first browser that has a Facebook login (c_user cookie).
  const errors: string[] = [];
  for (const b of ["chrome", "firefox"] as const) {
    try {
      const cookies = extract(b);
      if (getCookieValue(cookies, "c_user")) return { browser: b, cookies };
      errors.push(`${b}: no logged-in Facebook session found`);
    } catch (err) {
      errors.push(`${b}: ${(err as Error).message}`);
    }
  }
  throw new Error(
    "Could not find Facebook cookies in Chrome or Firefox.\n" +
      errors.join("\n")
  );
}

export function cookiesToHeader(cookies: FacebookCookie[]): string {
  return cookies
    .map((c) => {
      // Strip non-Latin1 chars — fetch rejects them in Cookie headers
      const safe = c.value.replace(/[^\x00-\xFF]/g, "");
      return `${c.name}=${safe}`;
    })
    .join("; ");
}

export function getCookieValue(
  cookies: FacebookCookie[],
  name: string
): string | undefined {
  return cookies.find((c) => c.name === name)?.value;
}
