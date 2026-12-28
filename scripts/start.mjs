#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "..");
const isWindows = process.platform === "win32";
const envPath = path.join(projectRoot, ".env");
const envLocalPath = path.join(projectRoot, ".env.local");
const exampleEnvPath = path.join(projectRoot, ".env.example");
let serverProcess;

function log(message) {
  console.log(`\n${message}`);
}

function readEnvValue(name) {
  if (process.env[name]) return process.env[name];
  // Next.js and drizzle.config.ts prefer .env.local over .env; mirror that.
  const envFilePath = existsSync(envLocalPath) ? envLocalPath : envPath;
  if (!existsSync(envFilePath)) return undefined;

  const line = readFileSync(envFilePath, "utf8")
    .split(/\r?\n/)
    .find((entry) => entry.trim().startsWith(`${name}=`));

  if (!line) return undefined;
  let value = line.slice(line.indexOf("=") + 1).trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return value;
}

function prepareEnvironmentFile() {
  // Prefer an existing .env.local (current setup), then .env; otherwise create .env.
  const targetEnvPath = existsSync(envLocalPath)
    ? envLocalPath
    : envPath;
  let contents = existsSync(targetEnvPath)
    ? readFileSync(targetEnvPath, "utf8")
    : existsSync(exampleEnvPath)
      ? readFileSync(exampleEnvPath, "utf8")
      : "DATABASE_URL=postgresql://postgres:123@127.0.0.1:5432/loan_db\n";
  const created = !existsSync(targetEnvPath);

  if (created) {
    log("ساخت فایل تنظیمات محلی .env ...");
  }

  const secretLine = /^\s*JWT_SECRET\s*=\s*(.*?)\s*$/m;
  const secretMatch = contents.match(secretLine);
  const secretValue = secretMatch?.[1]?.replace(/^['"]|['"]$/g, "");
  // Both the placeholder from the original patch and the one currently in
  // .env.example must be replaced with a random secret.
  const hasPlaceholderSecret = !!secretValue && [
    "replace-this-with-a-random-secret",
    "change-me-to-a-long-random-string",
  ].some((placeholder) => secretValue.startsWith(placeholder));

  if (!secretMatch || hasPlaceholderSecret || !secretMatch[1].trim()) {
    const secret = randomBytes(32).toString("base64url");
    if (secretMatch) {
      contents = contents.replace(secretLine, `JWT_SECRET=${secret}`);
    } else {
      contents = `${contents.trimEnd()}\nJWT_SECRET=${secret}\n`;
    }
  }

  if (created || contents !== readFileSync(targetEnvPath, "utf8")) {
    writeFileSync(targetEnvPath, contents, { encoding: "utf8", mode: 0o600 });
  }
}

function commandFor(command, args) {
  if (!isWindows) return { command, args };

  // Docker and npm are .cmd/.bat shims on Windows; invoke them through cmd.exe.
  const commandLine = [command, ...args]
    .map((argument) => {
      const value = String(argument);
      return /[\s&|<>^()]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    })
    .join(" ");

  return {
    command: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", commandLine],
  };
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    const invocation = commandFor(command, args);
    const child = spawn(invocation.command, invocation.args, {
      cwd: projectRoot,
      stdio: "inherit",
      windowsHide: false,
      ...options,
    });

    child.once("error", (error) => resolve({ code: null, error }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
}

function canConnect(host, port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let finished = false;
    const finish = (connected) => {
      if (finished) return;
      finished = true;
      socket.destroy();
      resolve(connected);
    };

    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function waitForDatabase(host, port, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await canConnect(host, port, 1000)) return true;
    await delay(1000);
  }
  return false;
}

function openBrowser(url) {
  let command;
  let args;

  if (process.platform === "win32") {
    command = process.env.ComSpec || "cmd.exe";
    args = ["/d", "/s", "/c", `start "" "${url}"`];
  } else if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else {
    command = "xdg-open";
    args = [url];
  }

  const browser = spawn(command, args, {
    cwd: projectRoot,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  browser.once("error", () => {
    console.log(`مرورگر خودکار باز نشد؛ این نشانی را باز کنید: ${url}`);
  });
  browser.unref();
}

async function waitForWebServer(url, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverProcess?.exitCode !== null && serverProcess?.exitCode !== undefined) {
      throw new Error(`سرور با کد ${serverProcess.exitCode} متوقف شد.`);
    }

    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (response.status < 500) return;
    } catch {
      // The development server is still starting; retry until the deadline.
    }
    await delay(750);
  }
  throw new Error("سرور در زمان مقرر آماده نشد. پیام‌های خطای بالا را بررسی کنید.");
}

async function main() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 20 || (major === 20 && minor < 9)) {
    throw new Error("برای اجرای پروژه Node.js نسخهٔ 20.9 یا جدیدتر لازم است.");
  }

  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("مقدار PORT معتبر نیست؛ از عددی بین 1 تا 65535 استفاده کنید.");
  }

  prepareEnvironmentFile();

  if (!existsSync(path.join(projectRoot, "node_modules"))) {
    log("نصب وابستگی‌های پروژه (ممکن است بار اول چند دقیقه طول بکشد) ...");
    const install = await runCommand("npm", ["ci"]);
    if (install.error) {
      throw new Error(`اجرای npm ناموفق بود: ${install.error.message}`);
    }
    if (install.code !== 0) {
      throw new Error("نصب وابستگی‌ها انجام نشد. اتصال اینترنت و نصب بودن npm را بررسی کنید.");
    }
  }

  const databaseUrl = readEnvValue("DATABASE_URL");
  if (!databaseUrl) {
    throw new Error("DATABASE_URL در فایل‌های .env.local یا .env تنظیم نشده است.");
  }

  let database;
  try {
    database = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL معتبر نیست؛ مقدار آن را در فایل .env بررسی کنید.");
  }

  const databaseHost = database.hostname.replace(/^\[|\]$/g, "");
  const databasePort = Number(database.port || 5432);
  const localDatabase = ["localhost", "127.0.0.1", "::1"].includes(databaseHost);

  if (!(await canConnect(databaseHost, databasePort))) {
    if (!localDatabase) {
      throw new Error(
        `به PostgreSQL در ${databaseHost}:${databasePort} دسترسی نیست. سرویس پایگاه‌داده را روشن کنید یا DATABASE_URL را در .env.local یا .env اصلاح کنید.`,
      );
    }

    log("در حال راه‌اندازی PostgreSQL محلی با Docker Compose ...");
    const databaseStart = await runCommand("docker", ["compose", "up", "-d", "db"]);
    if (databaseStart.error || databaseStart.code !== 0) {
      throw new Error(
        "پایگاه‌داده راه‌اندازی نشد. Docker Desktop را نصب و اجرا کنید، یا PostgreSQL محلی را روشن کرده و DATABASE_URL را در .env.local یا .env تنظیم کنید.",
      );
    }
  } else {
    log("اتصال به PostgreSQL آماده است.");
  }

  if (!(await waitForDatabase(databaseHost, databasePort))) {
    throw new Error(
      `PostgreSQL در ${databaseHost}:${databasePort} پس از 60 ثانیه آماده نشد. وضعیت Docker یا تنظیم DATABASE_URL را بررسی کنید.`,
    );
  }

  log("در حال آماده‌سازی جداول پایگاه‌داده ...");
  const migration = await runCommand("npm", ["run", "db:push"]);
  if (migration.error || migration.code !== 0) {
    throw new Error("ساخت/به‌روزرسانی جداول پایگاه‌داده (db:push) ناموفق بود. پیام‌های بالا را بررسی کنید.");
  }

  const url = `http://127.0.0.1:${port}`;
  if (await canConnect("127.0.0.1", port)) {
    throw new Error(`درگاه ${port} در حال استفاده است. برنامهٔ دیگری را ببندید یا PORT دیگری تعیین کنید.`);
  }

  const nextExecutable = path.join(projectRoot, "node_modules", "next", "dist", "bin", "next");
  if (!existsSync(nextExecutable)) {
    throw new Error("Next.js نصب نشده است؛ پوشهٔ node_modules را پاک کنید و دوباره اجرا کنید.");
  }

  log(`در حال اجرای سامانه در ${url} ...`);
  serverProcess = spawn(
    process.execPath,
    [nextExecutable, "dev", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: projectRoot, stdio: "inherit", env: process.env, windowsHide: false },
  );

  serverProcess.once("error", (error) => {
    console.error(`اجرای سرور ناموفق بود: ${error.message}`);
  });
  const serverExit = new Promise((resolve) => {
    serverProcess.once("close", (code) => resolve(code ?? 0));
  });

  await waitForWebServer(url);
  log(`سامانه آماده است؛ مرورگر در حال باز شدن: ${url}`);
  openBrowser(url);
  console.log("برای توقف سرور، کلیدهای Ctrl+C را در این پنجره بزنید.\n");

  process.once("SIGINT", () => serverProcess.kill("SIGINT"));
  process.once("SIGTERM", () => serverProcess.kill("SIGTERM"));
  const exitCode = await serverExit;
  process.exitCode = exitCode;
}

main().catch((error) => {
  console.error(`\nخطا در اجرای سامانه: ${error.message}\n`);
  if (serverProcess && serverProcess.exitCode === null) {
    serverProcess.kill("SIGTERM");
  }
  process.exitCode = 1;
});
