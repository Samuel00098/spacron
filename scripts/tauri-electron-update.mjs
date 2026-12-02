import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const [tag, installer] = process.argv.slice(2);
const version = /^v?(\d+\.\d+\.\d+)$/.exec(tag ?? "")?.[1];
const app = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

if (!version || version !== app.version) {
  throw new Error("The release tag must match the stable version in package.json.");
}
if (!installer || !/^Spacron-Setup-[\w.-]+\.exe$/.test(basename(installer))) {
  throw new Error("Pass the Windows installer with its final GitHub asset name.");
}
if (!(await stat(installer)).size) {
  throw new Error("The Windows installer is empty.");
}

const signature = (await readFile(`${installer}.sig`, "utf8")).trim();
if (!/^untrusted comment:.*\n/s.test(Buffer.from(signature, "base64").toString("utf8"))) {
  throw new Error("The installer needs a signature from the Tauri signer.");
}

const url = `https://github.com/Samuel00098/spacron-releases/releases/download/${tag}/${basename(installer)}`;
await writeFile(
  join(dirname(installer), "latest.json"),
  JSON.stringify({ version, platforms: { "windows-x86_64-nsis": { signature, url } } }, null, 2) + "\n",
);
