import { main } from "./main";

// The `ci-failure-triage` command. Sets the exit code and lets Node finish writing standard output.
main(process.argv.slice(2), {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  env: process.env,
  cwd: process.cwd(),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`ci-failure-triage: unexpected error${e instanceof Error ? `: ${e.message}` : ""}\n`);
    process.exitCode = 2;
  },
);
