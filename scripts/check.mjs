import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targets = [];

for (const directory of ["src", "scripts"]) {
  try {
    for (const name of readdirSync(path.join(root, directory))) {
      if (name.endsWith(".js") || name.endsWith(".mjs")) {
        targets.push(path.join(directory, name));
      }
    }
  } catch {
    /* la carpeta puede no existir */
  }
}

for (const name of ["public/app.js", "public/sw.js"]) {
  targets.push(name);
}

let failed = 0;
for (const target of targets) {
  const result = spawnSync(process.execPath, ["--check", path.join(root, target)], {
    stdio: "inherit",
  });
  if (result.status === 0) {
    console.log(`OK ${target}`);
  } else {
    failed += 1;
    console.error(`FALLO ${target}`);
  }
}

console.log(`\n${targets.length - failed}/${targets.length} archivos correctos.`);
process.exit(failed === 0 ? 0 : 1);
