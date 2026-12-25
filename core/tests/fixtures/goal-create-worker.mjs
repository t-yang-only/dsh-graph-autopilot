import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const [root, name] = process.argv.slice(2);
const originalOpen = fs.openSync;
fs.openSync = function (file, flags, ...rest) {
  if (String(file) === path.join(root, ".goal-id-reservations", "g-001") && flags === "wx") {
    fs.writeFileSync(path.join(root, `ready-${name}`), "ready");
    const deadline = Date.now() + 15000;
    while (!fs.existsSync(path.join(root, "continue")) && Date.now() < deadline) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    if (!fs.existsSync(path.join(root, "continue"))) throw new Error("barrier timed out");
  }
  return originalOpen.call(fs, file, flags, ...rest);
};
syncBuiltinESMExports();
const { createGoal } = await import("../../ops.ts");
const id = createGoal(root, { title: `goal-${name}`, version: "standalone", actor: name });
console.log(JSON.stringify({ name, id }));
