// Builds index.html from web/: the shell, a small viem bundle, the contracts' own ABIs, the policy check and the app.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ROOT, compile } from "./compile.mjs";
import { DISPATCH_ABI } from "./hyperlane.mjs";

const web = (f) => path.join(ROOT, "web", f);
const built = compile();
const pick = (abi, names) => abi.filter((f) => f.type === "error" || (f.type === "function" && names.includes(f.name)));
export const pageAbis = () => ({
  seat: pick(built.seat.abi, ["accounting", "caseIds", "stage", "getCase", "returnable", "bondFor", "openClaim", "answer", "appeal", "reply", "execute", "settleBond", "collect"]),
  factory: pick(built.factory.abi, ["tillCount", "tills", "ownerOf", "nameOf", "liveVersion", "policy", "openTill", "publish"]),
  checkout: pick(built.checkout.abi, ["order", "ordersOfBuyer", "ordersOfTill", "pay"]),
  protocol: pick(built.protocol.abi, ["nonce", "payments"]),
  till: pick(built.till.abi, ["withdraw", "refund"]),
  token: pick(built.token.abi, ["decimals", "balanceOf", "allowance", "approve"]),
  mailbox: pick(built.mailbox.abi, ["delivered"]),
  glMailbox: DISPATCH_ABI,
});

if (process.argv[1]?.endsWith("page.mjs")) {
  // PAGE_LIB may name an already bundled file, for a machine without the npm packages.
  const bundle = async () => {
    const esbuild = createRequire(import.meta.url)(process.env.ESBUILD || "esbuild");
    const { outputFiles: [out] } = await esbuild.build({
      entryPoints: [web("lib.mjs")], bundle: true, minify: true, format: "iife", globalName: "CW", platform: "browser", target: "es2022", write: false, legalComments: "none",
    });
    return out.text;
  };
  const lib = process.env.PAGE_LIB ? fs.readFileSync(process.env.PAGE_LIB, "utf8") : await bundle();
  const safe = (s) => s.trim().replaceAll("</script", "<\\/script");
  const put = (html, mark, body) => html.replace(`<!-- ${mark} -->\n<!-- /${mark} -->`, () => `<!-- ${mark} -->\n<script>${body}</script>\n<!-- /${mark} -->`);
  let html = fs.readFileSync(web("shell.html"), "utf8");
  html = put(html, "lib", safe(lib));
  html = put(html, "abi", `const ABI=${JSON.stringify(pageAbis())};`);
  html = put(html, "policy", `\n${safe(fs.readFileSync(web("policy.js"), "utf8"))}\n`);
  html = put(html, "app", `\n${safe(fs.readFileSync(web("app.js"), "utf8"))}\n`);
  fs.writeFileSync(path.join(ROOT, "index.html"), html);
  console.log("index.html", (html.length / 1024).toFixed(0), "KB");
}
