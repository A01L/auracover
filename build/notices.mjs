// Собирает тексты лицензий всех библиотек, которые попадают в установщик: их авторы просят прикладывать
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const RULE = `\n${"=".repeat(80)}\n`;
const json = file => JSON.parse(readFileSync(file, "utf8"));

/** Пакеты из склеенного кода и те, что едут рядом отдельными файлами */
function shipped(metafile) {
    const folders = new Set();
    for (const { inputs } of Object.values(metafile.outputs)) {
        for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
            const folder = bytesInOutput > 0 && /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1];
            if (folder) folders.add(folder);
        }
    }
    for (const [folder, { dev }] of Object.entries(json("package-lock.json").packages)) {
        if (folder && !dev && existsSync(`${folder}/package.json`)) folders.add(folder);
    }
    return [...folders];
}

export function writeNotices(metafile) {
    const texts = new Map(); // одинаковые тексты печатаем один раз
    const silent = [];
    for (const folder of shipped(metafile)) {
        const info = json(`${folder}/package.json`);
        const license = typeof info.license === "string" ? info.license : info.license?.type ?? info.licenses?.[0]?.type;
        const link = String(info.repository?.url ?? info.repository ?? info.homepage ?? `https://www.npmjs.com/package/${info.name}`)
            .replace(/^git\+|\.git$/g, "").replace(/^github:/, "https://github.com/");
        const title = `${info.name} ${info.version} (${license ?? "see text"})\n    ${link}`;
        const files = readdirSync(folder).filter(name => /(^|MIT-)(licen[cs]e|copying|notice)/i.test(name) && !/^GPL-/.test(name) && !/\.(js|json)$/i.test(name));
        const author = typeof info.author === "string" ? info.author : info.author?.name;
        const missing = `build/licenses/${info.name.replace("/", "-")}.txt`; // текст есть в репозитории автора, но не в пакете
        const text = files.map(name => readFileSync(`${folder}/${name}`, "utf8").trim()).join("\n\n")
            || (existsSync(missing) && readFileSync(missing, "utf8").trim())
            || `Licensed under ${license}.${author ? ` Author: ${author}.` : ""} The package contains no separate license file.`;
        if (!files.length && !existsSync(missing)) silent.push(`${info.name} (${license})`);
        texts.set(text, new Set(texts.get(text)).add(title));
    }
    const font = readFileSync("ui/assets/onest-LICENSE.txt", "utf8").trim();
    texts.set(font, new Set(["Onest typeface (OFL-1.1)\n    https://github.com/googlefonts/onest"]));
    const parts = [...texts].map(([text, titles]) => [[...titles].sort().join("\n"), text]).sort(([a], [b]) => a.localeCompare(b));
    writeFileSync("out/THIRD-PARTY-LICENSES.txt", [
        "Auracover is free software under the GNU General Public License, version 3. Its text is in LICENSE.txt.",
        "Source code: https://github.com/A01L/auracover",
        "\nAuracover includes the third-party software listed below. Each part stays under its own license.",
        "The source of zigbee-on-host, which is under the GPL too: https://github.com/Nerivec/zigbee-on-host/tree/v0.3.4",
        "Electron and Chromium notices are in LICENSE.electron.txt and LICENSES.chromium.html.",
        ...parts.map(([titles, text]) => `${RULE}${titles}\n\n${text}`),
    ].join("\n").replace(/\r?\n/g, "\r\n"));
    return { packages: [...texts.values()].reduce((sum, titles) => sum + titles.size, 0), silent };
}
