import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, "dist");
const srcDir = path.join(__dirname, "src");
fs.mkdirSync(distDir, { recursive: true });

// 1. Scan ui/src/**/*.{ts,tsx} for Tailwind utility candidates
const scanner = new Scanner({
  sources: [
    {
      base: srcDir,
      pattern: "**/*.{ts,tsx}",
      negated: false,
    },
  ],
});
const candidates = scanner.scan();

// 2. Compile Tailwind v4 + tokens.css + app.css + @xyflow/react CSS and minify
const appCssPath = path.join(srcDir, "styles", "app.css");
const appCssSource = fs.readFileSync(appCssPath, "utf8");
const xyflowCssPath = require.resolve("@xyflow/react/dist/style.css");
const xyflowCssSource = fs.readFileSync(xyflowCssPath, "utf8");

const compiled = await compile(appCssSource, {
  base: path.dirname(appCssPath),
  from: appCssPath,
  onDependency: () => {},
});

const rawTailwindCss = compiled.build(candidates);
const combinedCss = `${xyflowCssSource}\n${rawTailwindCss}`;
const optimizedCss = optimize(combinedCss, {
  file: appCssPath,
  minify: true,
});

if (!optimizedCss.code.includes(".react-flow__") || !optimizedCss.code.includes("--xy-")) {
  throw new Error("@xyflow/react CSS rules or --xy- custom properties were stripped during optimization");
}

// 3. Bundle React + TypeScript entrypoint with esbuild
const entryPath = path.join(srcDir, "main.tsx");
const result = await esbuild.build({
  entryPoints: [entryPath],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2020"],
  minify: true,
  jsx: "automatic",
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  write: false,
});

const jsCode = result.outputFiles[0].text;
const cssCode = optimizedCss.code;

// Prevent accidental </script> or </style> termination inside inline bundle
const safeJs = jsCode.replaceAll("</script>", "<\\/script>");
const safeCss = cssCode.replaceAll("</style>", "<\\/style>");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Google Flow Studio</title>
  <style>${safeCss}</style>
</head>
<body>
  <div id="root"></div>
  <script>${safeJs}</script>
</body>
</html>
`;

const outPath = path.join(distDir, "studio.html");
fs.writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${Buffer.byteLength(html, "utf8")} bytes)`);
