import {recordManagerWakeupFailure} from "../autopilot.ts";
const [, , root, source, owner, error] = process.argv;
recordManagerWakeupFailure(root, source, owner, error);
