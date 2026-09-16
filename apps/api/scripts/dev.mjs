#!/usr/bin/env node
/**
 * Dev 启动器 —— 解决两个反复咬人的问题:
 *
 *   1. **单实例**: SWC watch 偶尔会留下僵尸进程, 或上一次没退干净 → 新进程抢不到端口 / 双跑。
 *      启动前**按端口**(API_PORT, 默认 3001)精确杀掉占用进程 —— 不用进程名模糊匹配
 *      (之前用 "pnpm dev" 名字过滤误杀过别的 workspace 进程)。
 *
 *   2. **内存 + 自愈**: 低空闲内存下 swc watch 偶发崩退, 留下一个**死掉但端口已释放**的服务,
 *      前端一直 502。这里给子进程加 V8 堆上限(逼 GC, RSS 不失控)并**监督重启**:
 *      崩了就退避重启; 跑稳超过 STABLE_MS 就把重启计数清零(只有真·连环崩才放弃)。
 *
 * 用法: 仍是 `pnpm dev` (package.json 的 dev 脚本已指到这里)。原始命令保留为 `pnpm dev:raw`。
 */
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const nestBin = require.resolve('@nestjs/cli/bin/nest.js');

const PORT = Number(process.env.API_PORT || 3001);
const HEAP_MB = Number(process.env.API_DEV_HEAP_MB || 2048);
const MAX_RESTARTS = 8;       // 连续崩这么多次还没跑稳 → 放弃(避免热循环刷屏)
const STABLE_MS = 30_000;     // 跑满这么久算"稳", 之后再崩重置计数
const isWin = process.platform === 'win32';

/** 找出监听 PORT 的进程 PID(跨平台), 返回去重后的数组 */
function pidsOnPort(port) {
  try {
    if (isWin) {
      // netstat: 取 LISTENING 行最后一列 PID
      const out = execSync(`netstat -ano -p TCP`, { encoding: 'utf8' });
      const pids = new Set();
      for (const line of out.split(/\r?\n/)) {
        if (!/LISTENING/i.test(line)) continue;
        const cols = line.trim().split(/\s+/);
        const local = cols[1] || '';
        if (local.endsWith(`:${port}`)) {
          const pid = cols[cols.length - 1];
          if (/^\d+$/.test(pid) && pid !== '0') pids.add(pid);
        }
      }
      return [...pids];
    }
    const out = execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`, { encoding: 'utf8' });
    return out.split(/\s+/).filter((p) => /^\d+$/.test(p));
  } catch {
    return []; // netstat/lsof 没命中 → 非 0 退出, 当作"没有占用"
  }
}

function killPort(port) {
  const pids = pidsOnPort(port);
  if (!pids.length) return;
  console.warn(`[dev] port ${port} 被 PID ${pids.join(', ')} 占用 → 杀掉以保证单实例`);
  for (const pid of pids) {
    try {
      if (isWin) execSync(`taskkill /F /PID ${pid} /T`, { stdio: 'ignore' });
      else process.kill(Number(pid), 'SIGKILL');
    } catch {
      /* 已经没了就算了 */
    }
  }
}

let child = null;
let shuttingDown = false;
let restarts = 0;
let startedAt = 0;

function start() {
  startedAt = Date.now();
  const node = process.execPath;
  const extraHeap = `--max-old-space-size=${HEAP_MB}`;
  const NODE_OPTIONS = [process.env.NODE_OPTIONS || '', extraHeap].join(' ').trim();
  console.log(`[dev] 启动 API watch (swc) · 堆上限 ${HEAP_MB}MB · 端口 ${PORT}`);
  child = spawn(node, [nestBin, 'start', '-b', 'swc', '--watch'], {
    stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS },
  });
  child.on('exit', (code, signal) => {
    child = null;
    if (shuttingDown) return;
    // nest watch 正常情况下不会自己退出; 退了 = 崩了 → 监督重启
    const ranMs = Date.now() - startedAt;
    if (ranMs > STABLE_MS) restarts = 0; // 跑稳过 → 这次崩不计入连环
    restarts++;
    if (restarts > MAX_RESTARTS) {
      console.error(`[dev] watch 连续崩 ${MAX_RESTARTS} 次仍起不来, 放弃。请检查代码/内存。`);
      process.exit(1);
    }
    const delay = Math.min(restarts * 1000, 5000);
    console.warn(`[dev] watch 退出 (code=${code} signal=${signal}) · ${delay}ms 后重启 (#${restarts})`);
    setTimeout(() => !shuttingDown && start(), delay);
  });
}

function shutdown(sig) {
  shuttingDown = true;
  if (child) {
    try { child.kill(sig === 'SIGINT' ? 'SIGINT' : 'SIGTERM'); } catch { /* noop */ }
  }
  // 给子进程一点时间收尾再退
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

killPort(PORT);
start();
