import { reply } from "./index";

const message = process.argv.slice(2).join(" ").trim();
if (!message) {
  console.error('Usage: bun --env-file=bot/.env agent/cli.ts "메시지"');
  process.exitCode = 1;
} else {
  const start = performance.now();
  // Local testing never executes mutating APIs, including handoff.
  const answer = await reply(process.env.AGENT_USER_ID ?? "local-cli", message, { readOnly: true });
  console.log(answer);
  console.log(`latency_ms=${Math.round(performance.now() - start)}`);
}
