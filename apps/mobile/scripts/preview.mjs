/*
 * `pnpm --filter @relay/mobile preview`: the app's screens in a browser, to look at them without a phone.
 * Builds the app for the web and serves it on the web app's own address (WEB_URL), passing /api on to the
 * API: Relay only takes sign-ins from there. So stop the web app first, and have the API and realtime running.
 */
import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, request } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const web = new URL(process.env.WEB_URL ?? "http://localhost:3200");
const api = new URL(process.env.API_URL ?? "http://localhost:3201");
const realtime = new URL(process.env.REALTIME_URL ?? "http://localhost:3203");
const files = join(app, "dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".ttf": "font/ttf", ".png": "image/png" };

const built = spawnSync("npx", ["expo", "export", "--platform", "web", "--output-dir", files], {
  cwd: app,
  stdio: "inherit",
  env: { ...process.env, EXPO_PUBLIC_RELAY_URL: web.origin },
});
if (built.status) process.exit(built.status);

createServer((req, res) => {
  const { pathname } = new URL(req.url, web);
  if (pathname.startsWith("/api/")) {
    // Live updates have their own process, as in the web app's next.config.ts.
    const to = pathname.startsWith("/api/events") ? realtime : api;
    const passed = request(new URL(req.url, to), { method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    passed.on("error", () => (res.headersSent ? res.end() : res.writeHead(502).end()));
    res.on("close", () => passed.destroy());
    return void req.pipe(passed);
  }
  const wanted = join(files, normalize(decodeURIComponent(pathname)));
  const file = existsSync(wanted) && statSync(wanted).isFile() ? wanted : join(files, "index.html");
  res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
}).listen(Number(web.port || 80), "127.0.0.1", () => console.log(`The app's screens: ${web.origin}`));
