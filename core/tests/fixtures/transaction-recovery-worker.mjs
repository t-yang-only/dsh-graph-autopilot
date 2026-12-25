import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const [root, mode, name, stale] = process.argv.slice(2);
if (mode === "race") {
  const read = fs.readFileSync;
  let observed = false;
  fs.readFileSync = function (file, ...args) {
    const value = read.call(fs, file, ...args);
    if (!observed && String(file) === path.join(root, ".lock.race") && String(value).trim() === stale) {
      observed = true;
      fs.writeFileSync(path.join(root, `ready-${name}`), "ready");
      const deadline = Date.now() + 15000;
      while (!fs.existsSync(path.join(root, "continue")) && Date.now() < deadline) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
      if (!fs.existsSync(path.join(root, "continue"))) throw new Error("barrier timed out");
    }
    return value;
  };
} else if (mode === "hold-recovery") {
  const remove = fs.rmSync;
  fs.rmSync = function (file, ...args) {
    if (String(file) === path.join(root, ".lock.race")) {
      fs.writeFileSync(path.join(root, "recovering"), "ready");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
    }
    return remove.call(fs, file, ...args);
  };
} else if (mode === "hold-claim-before" || mode === "hold-claim-after") {
  const link = fs.linkSync;
  fs.linkSync = function (source, destination) {
    if (String(destination) !== path.join(root, ".lock.race")) return link.call(fs, source, destination);
    const pause = () => {
      fs.writeFileSync(path.join(root, "claim-paused"), "ready");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
    };
    if (mode === "hold-claim-before") pause();
    const result = link.call(fs, source, destination);
    if (mode === "hold-claim-after") pause();
    return result;
  };
}
syncBuiltinESMExports();
const { withTx } = await import("../../transaction.ts");
const result = withTx({ root, actor: name }, { lockName: "race", lockTimeoutMs: mode === "probe" ? 400 : 10000 }, () => {
  if (mode !== "race") return { value: "entered", events: [] };
  const file = path.join(root, "counter");
  const value = Number(fs.readFileSync(file, "utf8"));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  fs.writeFileSync(file, String(value + 1));
  return { value: value + 1, events: [] };
});
console.log(JSON.stringify(result));
process.exit(result.ok ? 0 : 1);
