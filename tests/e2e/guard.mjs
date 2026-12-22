// A real Firefox is started for tests only in the Linux VM: many launches make macOS's launchservicesd hang, and the
// whole Mac with it. CONTRIBUTING.md ("End-to-end checks in real Firefox") names the override.
const OVERRIDE = "CT_A_PERSON_CHECKS_FIREFOX_ON_THIS_MAC";

/** Throws on macOS. `instead` is the command to use. Call it before anything that starts Firefox. */
export function refuseOnMac(instead, {platform = process.platform, env = process.env} = {}) {
  if (platform !== "darwin" || env[OVERRIDE] === "yes") return;
  const error = new Error(`Tests don't start Firefox on macOS. They run in the Linux VM:\n  ${instead}`);
  // The message says it all.
  error.stack = error.message;
  throw error;
}
