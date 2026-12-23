// Склеивает код в несколько файлов: Matter — это тысячи мелких модулей, и по одному они открываются долго
import { rmSync } from "node:fs";
import { build } from "esbuild";
import { writeNotices } from "./notices.mjs";

rmSync("out", { recursive: true, force: true }); // у кусков в имени хэш: старые остались бы в сборке

const common = { bundle: true, minify: true, legalComments: "none", logLevel: "warning" };
const [main] = await Promise.all([
    build({
        ...common,
        entryPoints: { boot: "src/boot.mjs" },
        outdir: "out",
        outExtension: { ".js": ".mjs" },
        entryNames: "[name]",
        chunkNames: "[name]-[hash]",
        platform: "node",
        format: "esm",
        target: "node24",
        splitting: true,          // лампа и Bluetooth грузятся отдельно, окно их не ждёт
        keepNames: true,          // Matter узнаёт свои классы по именам
        external: ["electron", "@stoprocent/*", "@serialport/bindings-cpp", "bun:sqlite"],
        banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
        metafile: true,
    }),
    build({ ...common, entryPoints: { ui: "ui-src/main.js", capture: "ui-src/capture.js" }, outdir: "ui", format: "iife", target: "chrome140" }),
]);
for (const [file, { bytes }] of Object.entries(main.metafile.outputs)) console.log(`${Math.round(bytes / 1024)} КБ  ${file}`);
const { packages, silent } = writeNotices(main.metafile);
console.log(`Лицензии: ${packages} библиотек${silent.length ? `, без своего файла: ${silent.join(", ")}` : ""}`);
