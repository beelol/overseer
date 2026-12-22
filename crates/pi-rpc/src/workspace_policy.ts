// Gate Pi's built-in file tools before they touch the workspace.
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

async function workspacePath(root, name, create) {
  if (typeof name !== "string" || !name || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw Error("Use a workspace file path.");
  }
  const target = resolve(root, name);
  const within = relative(root, target);
  const parts = within ? within.split(sep) : [];
  if (isAbsolute(within) || parts[0] === ".." || parts.some(part => part.toLowerCase() === ".git")) {
    throw Error("This path is outside the permitted workspace.");
  }
  let directory = root;
  let version;
  for (let index = 0; index < parts.length; index++) {
    const path = join(directory, parts[index]);
    let stat;
    try {
      stat = await lstat(path, { bigint: true });
    } catch (error) {
      if (error.code === "ENOENT" && create && index === parts.length - 1) {
        return { target: path, within, version: undefined };
      }
      throw error;
    }
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1n))) {
      throw Error("Links and special files are outside the permitted workspace.");
    }
    version = [stat.dev, stat.ino, stat.mtimeNs, stat.size].join(":");
    directory = await realpath(path);
    if (directory !== path) throw Error("Use the exact workspace file path.");
  }
  return { target, within: within || ".", version };
}

export default function (pi) {
  const root = process.env.OVERSEER_PI_WORKSPACE;
  const mayWrite = process.env.OVERSEER_PI_WRITES === "ask";
  let approvals = 0;
  let rejected = 0;
  let waiting = false;
  const deniedFiles = new Set();
  const attemptedChanges = new Set();
  const block = (reason) => ({ block: true, reason, terminate: ++rejected >= 4 });

  pi.on("tool_call", async (event, ctx) => {
    try {
      const tool = event.toolName;
      const writes = tool === "write" || tool === "edit";
      if (tool !== "ls" && tool !== "read" && !writes) return block("Only workspace file tools are available.");
      if (writes && !mayWrite) return block("This Pi turn is read-only.");
      const location = await workspacePath(root, event.input.path ?? (tool === "ls" ? "." : undefined), tool === "write");
      if (writes) {
        if (location.within === ".") return block("Choose a file within the workspace.");
        if (waiting) return block("Another change is awaiting approval. Wait for that decision.");
        const change = tool === "write" ? { content: event.input.content } : { edits: event.input.edits };
        const preview = { tool, path: location.within, ...change };
        const request = JSON.stringify({ toolCallId: event.toolCallId, change: preview });
        const fingerprint = JSON.stringify(preview);
        const file = location.within.normalize("NFC").toLowerCase();
        if (deniedFiles.has(file) || attemptedChanges.has(fingerprint)) {
          return block("This change has already been decided. Do not retry it.");
        }
        if (Buffer.byteLength(request, "utf8") > 12000 || approvals >= 8) {
          return block("This change exceeds the approval limits for one Pi turn.");
        }
        if (!ctx.hasUI) return block("Overseer could not ask for approval.");
        attemptedChanges.add(fingerprint);
        approvals++;
        waiting = true;
        let allow;
        try {
          allow = await ctx.ui.confirm("Overseer workspace change", request);
        } finally {
          waiting = false;
        }
        if (!allow) {
          deniedFiles.add(file);
          return block("Overseer denied this change. Do not retry it.");
        }
        const checked = await workspacePath(root, location.within, tool === "write");
        if (checked.target !== location.target || checked.version !== location.version) {
          return block("The workspace file changed while awaiting approval.");
        }
      }
      event.input.path = location.target;
    } catch {
      return block("Pi could not verify the workspace file path or approval.");
    }
  });
  pi.registerCommand("overseer-workspace-policy", {
    description: "Overseer workspace policy is active",
    handler: async () => {},
  });
}
