"use strict";

// What the native host says about itself: the command that starts it, and why it cannot run (api/README.md, "Native
// messaging"). It comes from another program, so it is checked here before anything uses it. Pages show it as text only.

const HOST_TEXT_LIMIT = 1024;
const HOST_UNSAFE_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
// One word for a shell, quoted as native-rs/src/program.rs does. Anything else could run more than the host.
const HOST_SHELL_WORD = /^(?:~\/)?(?:[\p{Alphabetic}\p{N}/._\-+@%:,]|'[^']*'|\\')+$/u;

function hostTextIsSafe(text) {
  return typeof text === "string" && text.length <= HOST_TEXT_LIMIT && !HOST_UNSAFE_CHARACTERS.test(text);
}

// The command a host reported, or undefined for an older host or a value that is not a plain path or name.
function hostProgram(program) {
  if (!hostTextIsSafe(program) || !HOST_SHELL_WORD.test(program)) return undefined;
  return program === "context-tree" || /^(?:~\/|'?\/)/.test(program) ? program : undefined;
}

// The path in the doctor command that ends the "already running" sentence of hosts 0.25.0 to 0.28.0, which report no
// command in hello. A plain name is no better than the default command: host 0.24.0 always gives it.
function hostProgramInSentence(sentence) {
  if (typeof sentence !== "string") return undefined;
  const [, program] =
    /already running.*? `(.+) doctor(?: --browser \w+)?` shows details\.$/.exec(
      sentence.slice(0, 2 * HOST_TEXT_LIMIT),
    ) ?? [];
  return program === "context-tree" ? undefined : hostProgram(program);
}

// A command from host-commands.js, started the way the known host reported.
function hostCommand(command, program = HOST_PROGRAM) {
  return command && program + command.slice(HOST_PROGRAM.length);
}

const hostNumber = (value, max) => (Number.isInteger(value) && value > 0 && value <= max ? String(value) : "");
const hostPath = path => (hostTextIsSafe(path) && path.startsWith("/") ? path : "");

function anotherHostError(pid, doctor) {
  return contextTreeError("hostAlreadyRunning", pid && ` (PID ${pid})`, doctor);
}

const HOST_ERRORS = {
  alreadyRunning: ({pid}, doctor) => anotherHostError(hostNumber(pid, 0xffffffff), doctor),
  folderNotPrivate: ({path}) => hostPath(path) && contextTreeError("hostFolderNotPrivate", path),
  notASocket: ({path}) => hostPath(path) && contextTreeError("hostNotASocket", path),
  fileError: ({path, errno}) => {
    const number = hostNumber(errno, 9999);
    if (!hostPath(path) || !number) return null;
    // EPERM and EACCES have these numbers on both Linux and macOS.
    if (number === "1" || number === "13") return contextTreeError("hostNoPermission", path);
    return contextTreeError("hostFileError", path, number);
  },
};

// The reply for a host that says why it cannot run. A host sends a code with details for the pages to translate. For a
// code this extension does not know, and from hosts up to 0.28.0, which send none, the host's own sentence is shown.
function hostErrorReply(message, doctor) {
  const known = typeof message.code === "string" && Object.hasOwn(HOST_ERRORS, message.code);
  const error = known && HOST_ERRORS[message.code](message.details ?? {}, doctor);
  if (error) return errorReply(error);
  const text = (typeof message.error === "string" ? message.error : "")
    .slice(0, HOST_TEXT_LIMIT)
    .replace(new RegExp(HOST_UNSAFE_CHARACTERS, "gu"), " ")
    .trim();
  if (/already running/i.test(text)) {
    return errorReply(anotherHostError(/\(PID (\d{1,10})\)/.exec(text)?.[1] ?? "", doctor));
  }
  return text ? {ok: false, error: text} : errorReply(contextTreeError("hostDisconnected"));
}
