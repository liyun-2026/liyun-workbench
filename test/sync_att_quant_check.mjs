/**
 * 服务端 syncAttQuant 回归（纯 node，不需浏览器）
 *   node test/sync_att_quant_check.mjs
 * 判据：与前端 Quant.syncAtt 同一口径 —— 名目「考勤·迟到 N 分钟」、按分钟计分、
 *      规范 id q{班}{日期}{学号}、该删的**打墓碑**（不物理抹）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(path.join(ROOT, 'edge-functions/api/sync.js'), 'utf8');

/* 从源码里抠出 syncAttQuant（纯函数，只动 data） */
function extract(name){
  const start = SRC.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('找不到 ' + name);
  let i = SRC.indexOf('{', start), depth = 0, end = -1;
  for (; i < SRC.length; i++){
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}'){ depth--; if (!depth){ end = i + 1; break; } }
  }
  return SRC.slice(start, end);
}
const syncAttQuant = new Function('return ' + extract('syncAttQuant'))();

const CLS_A = 'clsA', CLS_B = 'clsB';
const D1 = '2026-12-07', D2 = '2026-12-08';
const S1 = 'stu01', S2 = 'stu02', S3 = 'stu03';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond){ pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
};
const mk = () => ({
  students: [
    { id: S1, classId: CLS_A, name: '刘艺霖' },
    { id: S2, classId: CLS_A, name: '包君豪' },
    { id: S3, classId: CLS_B, name: '别班同学' },
  ],
  quant_rules: [
    { id: 'r1', key: 'att:迟到', label: '迟到', delta: -2 },
    { id: 'r2', key: 'att:病假', label: '病假', delta: -1 },
    { id: 'r3', key: 'att:事假', label: '事假', delta: -2 },
  ],
  quant_log: [],
});
const live = (d, cls) => (d.quant_log || []).filter(x => x && !x._d && x.clsId === cls);
const dead = (d, cls) => (d.quant_log || []).filter(x => x && x._d && x.clsId === cls);

console.log('\n① 迟到按分钟（前沿旧版固定 −2 的病根）');
{
  const d = mk();
  d['att:' + D1] = [
    { studentId: S1, status: '迟到', pid: 'am', lateMin: 1 },
    { studentId: S2, status: '迟到', pid: 'pm', lateMin: 2 },
  ];
  syncAttQuant(d, CLS_A, D1);
  const r1 = live(d, CLS_A).find(x => x.studentId === S1);
  const r2 = live(d, CLS_A).find(x => x.studentId === S2);
  ok('1 分钟 → −2', r1 && r1.delta === -2, r1 && String(r1.delta));
  ok('1 分钟名目 = 考勤·迟到 1 分钟', r1 && r1.label === '考勤·迟到 1 分钟', r1 && r1.label);
  ok('2 分钟 → −4（不是 −2）', r2 && r2.delta === -4, r2 && String(r2.delta));
  ok('2 分钟名目 = 考勤·迟到 2 分钟', r2 && r2.label === '考勤·迟到 2 分钟', r2 && r2.label);
  ok('id 定死 = q{班}{日期}{学号}', r1 && r1.id === 'q' + CLS_A + D1 + S1, r1 && r1.id);
  ok('两人各一条，没被合并', live(d, CLS_A).length === 2, String(live(d, CLS_A).length));
}

console.log('\n② 超过 10 分钟一律 −20');
{
  const d = mk();
  d['att:' + D1] = [{ studentId: S1, status: '迟到', pid: 'am', lateMin: 15 }];
  syncAttQuant(d, CLS_A, D1);
  const r = live(d, CLS_A)[0];
  ok('15 分钟 → −20', r && r.delta === -20, r && String(r.delta));
  ok('名目带分钟 = 考勤·迟到 15 分钟', r && r.label === '考勤·迟到 15 分钟', r && r.label);
}

console.log('\n③ 旧随机 id 残留 → 打墓碑，不物理抹');
{
  const d = mk();
  d['att:' + D1] = [
    { studentId: S1, status: '迟到', pid: 'am', lateMin: 1 },
    { studentId: S2, status: '迟到', pid: 'pm', lateMin: 2 },
  ];
  /* 12/07 14:32 那两条旧写法：随机 id、无名目落人 */
  d.quant_log = [
    { id: 'mxabc001', clsId: CLS_A, date: D1, label: '考勤·迟到 1 分钟', delta: -2, _src: 'att', _u: 1000 },
    { id: 'mxabc002', clsId: CLS_A, date: D1, label: '考勤·迟到 2 分钟', delta: -4, _src: 'att', _u: 1001 },
  ];
  syncAttQuant(d, CLS_A, D1);
  ok('旧两条被标墓碑（仍在数组里）', dead(d, CLS_A).length === 2, String(dead(d, CLS_A).length));
  ok('数组没被抹短（4 条都在）', (d.quant_log || []).length === 4, String((d.quant_log || []).length));
  ok('活记录只剩新写的 2 条', live(d, CLS_A).length === 2, String(live(d, CLS_A).length));
  const sum = live(d, CLS_A).reduce((n, x) => n + x.delta, 0);
  ok('班分影响 = −6（不是 −10）', sum === -6, String(sum));
  ok('墓碑 _u 有更新（能传出去）', dead(d, CLS_A).every(x => x._u > 2000));
}

console.log('\n④ 幂等：连跑两次结果一样，不叠加');
{
  const d = mk();
  d['att:' + D1] = [
    { studentId: S1, status: '迟到', pid: 'am', lateMin: 1 },
    { studentId: S2, status: '迟到', pid: 'pm', lateMin: 2 },
  ];
  syncAttQuant(d, CLS_A, D1);
  const snap = JSON.stringify(live(d, CLS_A).map(x => [x.id, x.label, x.delta, x.studentId]));
  syncAttQuant(d, CLS_A, D1);
  const snap2 = JSON.stringify(live(d, CLS_A).map(x => [x.id, x.label, x.delta, x.studentId]));
  ok('两次结果完全一致', snap === snap2);
  ok('活记录仍 2 条', live(d, CLS_A).length === 2, String(live(d, CLS_A).length));
  ok('没产生重复墓碑', dead(d, CLS_A).length === 0, String(dead(d, CLS_A).length));
}

console.log('\n⑤ 状态改回正常 → 扣分撤销（打墓碑）');
{
  const d = mk();
  d['att:' + D1] = [{ studentId: S1, status: '迟到', pid: 'am', lateMin: 1 }];
  syncAttQuant(d, CLS_A, D1);
  ok('先记上 −2', live(d, CLS_A).length === 1);
  d['att:' + D1] = [{ studentId: S1, status: '正常', pid: 'am' }];
  syncAttQuant(d, CLS_A, D1);
  ok('改正常后活记录清空', live(d, CLS_A).length === 0, String(live(d, CLS_A).length));
  ok('原来那条变成墓碑', dead(d, CLS_A).length === 1, String(dead(d, CLS_A).length));
}

console.log('\n⑥ 一天点名两次，取最重的一次 + 分钟最多的');
{
  const d = mk();
  d['att:' + D1] = [
    { studentId: S1, status: '迟到', pid: 'am', lateMin: 1 },
    { studentId: S1, status: '正常', pid: 'pm' },
  ];
  syncAttQuant(d, CLS_A, D1);
  const r = live(d, CLS_A)[0];
  ok('上午迟到没被下午「正常」盖掉', r && r.delta === -2, r && String(r.delta));

  const d2 = mk();
  d2['att:' + D2] = [
    { studentId: S1, status: '迟到', pid: 'am', lateMin: 1 },
    { studentId: S1, status: '迟到', pid: 'pm', lateMin: 6 },
  ];
  syncAttQuant(d2, CLS_A, D2);
  const r2 = live(d2, CLS_A);
  ok('同一天两次迟到只记一条', r2.length === 1, String(r2.length));
  ok('取分钟多的那次（6 分钟 −12）', r2[0] && r2[0].delta === -12, r2[0] && String(r2[0].delta));
}

console.log('\n⑦ 跨班不串：只动本班本日');
{
  const d = mk();
  d['att:' + D1] = [
    { studentId: S1, status: '迟到', pid: 'am', lateMin: 1 },
    { studentId: S3, status: '迟到', pid: 'am', lateMin: 3 },
  ];
  d.quant_log = [{ id: 'keep1', clsId: CLS_B, date: D2, label: '换水（值日）', delta: 10, _u: 500 }];
  syncAttQuant(d, CLS_A, D1);
  ok('05 班只记自己那条', live(d, CLS_A).length === 1, String(live(d, CLS_A).length));
  ok('别班别的日期的记录纹丝不动', live(d, CLS_B).length === 1 && !dead(d, CLS_B).length);
}

console.log('\n⑧ 病假 / 事假仍旧按细则（不带分钟）');
{
  const d = mk();
  d['att:' + D2] = [
    { studentId: S1, status: '病假', pid: 'am' },
    { studentId: S2, status: '事假', pid: 'pm' },
  ];
  syncAttQuant(d, CLS_A, D2);
  const a = live(d, CLS_A).find(x => x.studentId === S1);
  const b = live(d, CLS_A).find(x => x.studentId === S2);
  ok('病假 −1、名目「病假」', a && a.delta === -1 && a.label === '病假', a && a.label + a.delta);
  ok('事假 −2、名目「事假」', b && b.delta === -2 && b.label === '事假', b && b.label + b.delta);
}

console.log('\n' + (fail ? '✗ ' + fail + ' 项失败 / ' : '') + '✓ 通过 ' + pass + ' 项，失败 ' + fail + ' 项');
process.exit(fail ? 1 : 0);
