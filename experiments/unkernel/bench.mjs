// Boot Alpine in unkernel, install llama.cpp, run llama-bench on a tiny GGUF.
// Usage: node bench.mjs [--cpus N] [--mem MiB] [--no-jit] [--model file.gguf] [--threads N]
import { parseArgs } from "node:util";
import { createKernel, fetchDistro, directBackend, nodeFs } from "unkernel/node";

const { values: a } = parseArgs({
  options: {
    cpus: { type: "string", default: "1" },
    mem: { type: "string", default: "2048" },
    "no-jit": { type: "boolean", default: false },
    model: { type: "string", default: "SmolLM2-135M-Instruct-Q4_K_M.gguf" },
    threads: { type: "string" },
    p: { type: "string", default: "32" },
    n: { type: "string", default: "16" },
    cmd: { type: "string" },
  },
});
const cpus = Number(a.cpus);
const threads = a.threads ?? String(cpus);
const models = new URL("../../models/", import.meta.url).pathname;
const t0 = performance.now();
const lap = (m) => console.log(`[host ${((performance.now() - t0) / 1000).toFixed(2)}s] ${m}`);

const vm = await createKernel({
  distro: await fetchDistro("alpine"),
  net: directBackend(),
  memoryMiB: Number(a.mem),
  cpus,
  jit: !a["no-jit"],
  mounts: { "/models": nodeFs(models) },
  log: () => {},
});
lap(`booted (cpus=${cpus}, mem=${a.mem}MiB, jit=${!a["no-jit"]})`);

const sh = async (cmd, user = "root") => {
  const s = performance.now();
  const r = await vm.exec("/bin/sh", ["-c", cmd], { user });
  const dt = ((performance.now() - s) / 1000).toFixed(2);
  lap(`$ ${cmd}  (${dt}s, exit ${r.exitCode})`);
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stdout.write(r.stderr);
  return r;
};

await sh("uname -a; nproc; free -m | head -2");
if (a.cmd) {
  await sh(a.cmd);
} else {
  const have = await vm.exec("/bin/sh", ["-c", "command -v llama-bench"], { user: "root" });
  if (have.exitCode !== 0) {
    await sh("grep -q community /etc/apk/repositories || sed -n 's/main$/community/p' /etc/apk/repositories >> /etc/apk/repositories; cat /etc/apk/repositories");
    await sh("apk update -q && apk add -q llama.cpp llama.cpp-cpu 2>&1 | tail -5; ls /usr/bin | grep -i llama");
  }
  await sh(`ls -la /models/${a.model}`);
  await sh(`llama-bench -m /models/${a.model} -t ${threads} -p ${a.p} -n ${a.n} -r 1 2>&1 | tail -8`);
}
await vm.exec("/sbin/poweroff", [], { user: "root" }).catch(() => {});
lap("done");
process.exit(0);
