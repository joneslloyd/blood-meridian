// Fake long-lived CLI for the process-sse spike. Reads NDJSON lines on stdin and,
// for each, writes 10 NDJSON lines to stdout 200 ms apart. The last line of each
// turn carries "done": true. Run with: bun fake-cli.ts
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pid = process.pid;
let turn = 0;
let buf = "";
const queue: string[] = [];
let busy = false;

async function drain() {
  if (busy) return;
  busy = true;
  while (queue.length > 0) {
    const line = queue.shift()!;
    turn += 1;
    let input: unknown = line;
    try {
      input = JSON.parse(line);
    } catch {}
    for (let i = 1; i <= 10; i++) {
      await sleep(200);
      const out = { pid, turn, seq: i, done: i === 10, t: Date.now(), echo: i === 1 ? input : undefined };
      process.stdout.write(JSON.stringify(out) + "\n");
    }
  }
  busy = false;
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  let nl: number;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) queue.push(line);
  }
  void drain();
});
process.stdin.on("end", () => {
  const wait = () => (busy || queue.length ? setTimeout(wait, 50) : process.exit(0));
  wait();
});
