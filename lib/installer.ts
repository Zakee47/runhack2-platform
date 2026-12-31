import type { Harness } from './race.ts';

// Where each hookable harness reads its hooks, and the event that fires when a person submits a prompt.
// Claude Code, Codex and Factory share one settings shape; Cursor has its own.
const hooks: Partial<Record<Harness, { file: string; prompt: string; stop?: string; shape: 'claude' | 'cursor' }>> = {
  'claude-code': { file: '.claude/settings.json', prompt: 'UserPromptSubmit', stop: 'Stop', shape: 'claude' },
  codex: { file: '.codex/hooks.json', prompt: 'UserPromptSubmit', stop: 'Stop', shape: 'claude' },
  factory: { file: '.factory/settings.json', prompt: 'UserPromptSubmit', stop: 'Stop', shape: 'claude' },
  cursor: { file: '.cursor/hooks.json', prompt: 'beforeSubmitPrompt', stop: 'stop', shape: 'cursor' },
};

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

// The script a runner pipes to `sh`. It installs `~/.runhack/runhack`, which reports that a prompt happened and
// when. It never reads the hook's input, so prompt text cannot leave the machine. Events that cannot be sent
// are queued and sent with the next one, and the hook always exits 0 so it can never block the coding tool.
export function installer(input: { origin: string; token: string; harness: Harness; runner: string; team: string }) {
  const hook = hooks[input.harness];
  const merge = hook ? `
merge() {
  file="$HOME/${hook.file}"; mkdir -p "$(dirname "$file")"
  if command -v node >/dev/null 2>&1; then
    RUNHACK_FILE="$file" RUNHACK_HARNESS='${input.harness}' node -e '
      const fs = require("fs"), file = process.env.RUNHACK_FILE, bin = process.env.HOME + "/.runhack/runhack";
      const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8") || "{}") : {};
      const add = (event, kind) => {
        const command = bin + " " + kind + " " + process.env.RUNHACK_HARNESS, list = (data.hooks ??= {})[event] ??= [];
        if (JSON.stringify(list).includes(command)) return;
        list.push(${hook.shape === 'claude' ? '{ hooks: [{ type: "command", command }] }' : '{ command }'});
      };
      ${hook.shape === 'cursor' ? 'data.version ??= 1;' : ''}
      add("${hook.prompt}", "prompt");${hook.stop ? ` add("${hook.stop}", "agent");` : ''}
      fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\\n");
    ' && echo "Hooked into $file" && return 0
  fi
  echo "Could not edit $file automatically (Node.js not found)."
  echo "Add a ${hook.prompt} hook that runs: $HOME/.runhack/runhack prompt ${input.harness}"
}
merge
` : `
echo "No verified prompt hook exists for this tool, so prompts are not reported automatically."
echo "Call this from your tool whenever a person submits a prompt:  ~/.runhack/runhack prompt ${input.harness}"
echo "Until an event arrives your team is watched by a marshal instead."
`;
  return `#!/bin/sh
# Run Hack 2 connection for ${input.runner} (${input.team}). Reports that a prompt happened and when. Never its text.
set -eu
dir="$HOME/.runhack"; mkdir -p "$dir"; chmod 700 "$dir"
umask 077
# One file per tool, so pairing a second tool leaves the first one reporting as itself.
echo ${input.harness} > "$dir/default"
cat > "$dir/env.${input.harness}" <<'RUNHACK_ENV'
RUNHACK_URL=${quote(`${input.origin}/api/agent/${input.harness}`)}
RUNHACK_TOKEN=${quote(input.token)}
RUNHACK_ENV
cat > "$dir/runhack" <<'RUNHACK_BIN'
#!/bin/sh
# Usage: runhack prompt|agent|test [tool]. Reads nothing from stdin.
exec </dev/null
dir="$HOME/.runhack"; tool="\${2:-$(cat "$dir/default")}"
case "$tool" in *[!a-z0-9-]*) exit 0 ;; esac
[ -f "$dir/env.$tool" ] || exit 0
. "$dir/env.$tool"
case "\${1:-}" in prompt) kind=human ;; agent) kind=autonomous ;; test) kind=autonomous ;; *) echo "usage: runhack prompt|agent|test"; exit 0 ;; esac
send() {
  curl -fsS --max-time 4 -X POST "$RUNHACK_URL" -H "authorization: Bearer $RUNHACK_TOKEN" -H 'content-type: application/json' \\
    -d "{\\"id\\":\\"$1\\",\\"at\\":$2,\\"kind\\":\\"$3\\"}" >/dev/null 2>&1
}
id="$(date +%s)-$$-$(od -An -N4 -tu4 /dev/urandom | tr -d ' ')"; at="$(date +%s)000"
if [ "$1" = test ]; then
  if send "test-$id" "$at" "$kind"; then echo "Run Hack 2: connected."; else echo "Run Hack 2: could not reach the race server."; fi
  exit 0
fi
(
  echo "$id $at $kind" >> "$dir/queue.$tool"
  mv "$dir/queue.$tool" "$dir/sending.$$" 2>/dev/null || exit 0
  while read -r qid qat qkind; do send "$qid" "$qat" "$qkind" || echo "$qid $qat $qkind" >> "$dir/queue.$tool"; done < "$dir/sending.$$"
  rm -f "$dir/sending.$$"
) >/dev/null 2>&1 &
exit 0
RUNHACK_BIN
chmod 700 "$dir/runhack"
${merge}
"$dir/runhack" test ${input.harness}
`;
}
