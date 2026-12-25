import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const [root, action] = process.argv.slice(2);
const read = fs.readFileSync;
const write = fs.writeFileSync;
if (action === "adopt") {
  fs.readFileSync = function (file, ...args) {
    if (String(file) === path.join(root, "autopilot-recommendations.json")) {
      write(path.join(root, "adoption-paused"), "ready");
      const deadline = Date.now() + 15000;
      while (!fs.existsSync(path.join(root, "continue-adoption")) && Date.now() < deadline) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
      if (!fs.existsSync(path.join(root, "continue-adoption"))) throw new Error("barrier timed out");
    }
    return read.call(fs, file, ...args);
  };
} else if (action === "stop") {
  const link = fs.linkSync;
  fs.linkSync = function (source, destination) {
    if (String(destination) === path.join(root, ".lock.autopilot-state")) {
      write(path.join(root, "stop-attempted"), "ready");
    }
    return link.call(fs, source, destination);
  };
  fs.writeFileSync = function (file, data, options) {
    if (String(file) === path.join(root, ".lock.autopilot-state") && options?.flag === "wx") {
      write(path.join(root, "stop-attempted"), "ready");
    }
    return write.call(fs, file, data, options);
  };
}
syncBuiltinESMExports();
const { adoptRecommendations, writeAutopilotState } = await import("../../autopilot.ts");
if (action === "adopt") {
  const result = adoptRecommendations(root, [1], { version: "standalone", actor: "fixture" });
  console.log(JSON.stringify({ action, result }));
} else if (action === "stop") {
  const result = writeAutopilotState(root, { steward: { enabled: false } }, { actor: "fixture" });
  write(path.join(root, "stop-committed"), "done");
  console.log(JSON.stringify({ action, shutdown: result.shutdown }));
} else {
  throw new Error("unknown action");
}
