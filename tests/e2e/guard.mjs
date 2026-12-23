// Tests start a real Firefox or Chromium only in the Linux VM: many launches of Firefox make macOS's launchservicesd
// hang, and the whole Mac with it.
//
// Only for a person who has to check something that the VM can't show: with this variable set to "yes" for one command,
// drive.mjs runs on a Mac, after `npm --prefix tests/e2e ci` and `(cd native-rs && cargo build --release)`. Agents must
// never set it. No other file names it, so that nobody uses it by accident.
export const OVERRIDE = "CT_A_PERSON_CHECKS_FIREFOX_ON_THIS_MAC";

/** Throws on macOS. `instead` is the command to use. Call it before anything that starts a browser. */
export function refuseOnMac(instead, {platform = process.platform, env = process.env} = {}) {
  if (platform !== "darwin" || env[OVERRIDE] === "yes") return;
  const error = new Error(`Tests don't start a browser on macOS. They run in the Linux VM:\n  ${instead}`);
  // The message says it all.
  error.stack = error.message;
  throw error;
}
