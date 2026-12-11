/**
 * 砺蕴工作系统 · 账号与数据服务（v2 · 多角色）
 * 路由：edge-functions/api/sync.js  →  https://你的域名/api/sync
 *
 * ── 相比 v1（单一口令）多了什么 ──
 *   1. 真正的账号：用户名 + 密码（加盐哈希）→ 登录后发一个签名令牌
 *   2. 五种角色：super（首位教务，权限最高）/ office（总教务：教务全管 + 账号管理，
 *      唯独动不了首位教务）/ admin（教务）/ teacher（授课老师）/ student（学生）
 *   3. 数据分两区：
 *        机构共享区 org/data  —— 名册、课表、考勤、作业、过关、量化、模考、体重、今日情况、通知、工单
 *        个人私有区 data/{uid} —— 每个人自己的设置（不共享、不参与机构统计）
 *   4. 服务端按角色过滤：授课老师只拿得到自己带的班、那些班的学员与记录、课表、通知、自己提的工单
 *   5. 账号由教务创建；只有首位教务与总教务能管理账号，
 *      且首位教务那个账号谁也动不了（总教务也不行），总教务全系统只准有一个
 *
 * ── 沿用 v1 的老规矩 ──
 *   · 强一致读：电脑改完手机立刻能拉到
 *   · 服务端按 id+时间戳合并，两端同时推也不丢数据
 *   · key 里不放明文用户名（全部 hash 过），控制台只读浏览也看不出谁是谁
 *   · 连续输错密码会锁 5 分钟
 */

import { getStore } from '@edgeone/pages-blob';

const MAX_FAIL = 5;
const LOCK_MS = 5 * 60 * 1000;
const MAX_BYTES = 900 * 1024;          // ==10.24== 700KB → 900KB：整包已经 715KB，700KB 只剩 867B 余量，
                                       // 布置一条作业就 413、改动永远推不上去（2026-12-08 主理人报的「作业同步不到班助」）。
                                       // 客户端已改成只推脏键 + 300KB 分批，这里再把兜底放宽一档；边缘函数请求体上限 1MB。
const SESSION_MS = 60 * 24 * 3600 * 1000;   // 登录状态保留 60 天
/* ==9.15== 增量同步版本戳。
   病根：v174 之前每次 pull 都把 500KB 的 org/data 整包读出来再整包返给浏览器，
   教务端 15 秒一轮、看板 30 秒一轮 → 6 天烧掉 10.74GB Blob 传输额度，账号被停。
   解法：另存一个几十字节的 org/ver，pull 先读它；版本一样就只回个人数据 + 时间，
   不碰 org/data。数据真变了（谁 push 过 / 跨日结算）版本才变，这时才走完整路径。 */
const stampVer = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ==9.19== 直写 org/data 之后必须换一次版本戳。
   2026-11-30 现场：主理人点了 5 次「一键生成密钥」，服务端 5 枚全在，
   界面上**一枚都没有**。根因是 v176 的增量同步 —— pull 先比 org/ver，
   同版本同一天就直接回 `{unchanged}`、一个字节数据都不返回。
   而 device_key / dev_pass / sys_acct / dev 核销这些路径是**绕过 push 直写 org/data** 的，
   没人去动 org/ver，于是教务端 pull 永远以为"没变化"，自己刚生成的码永远看不见。
   → 凡是绕过 push 写了 org/data 的地方，写完都叫一声 bumpVer。 */
async function bumpVer(s){
  try { await s.setJSON('org/ver', { v: stampVer(), day: todayCN() }); } catch(e){ /* 戳写不进去不影响数据本身 */ }
}
const todayCN  = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const MIN_PASS = 8;
/* ==5.37== 方案A（一人一密发放卡）：学生密码 = by + 6 位随机数字（共 8 位，==5.50== 由 6 位升到 8 位），
   好念好读、发给中小学生记得住；教职账号仍按 MIN_PASS=8。
   下限按角色分开判：建号（mkUser）/ 教务改密（op:'pass'）/ 自己改密（chpass），
   登录入口只做最宽的兜底检查（6 位，兼容 5.49 之前发出去的 6 位旧码），真实下限在写的那几步钉死。 */
const STUDENT_MIN_PASS = 6;
/* 换设备一次性密钥：8 位随机码（大小写+数字，去易混 0O1I），10 分钟有效、用一次即废 */
const DEVKEY_TTL = 10 * 60 * 1000;
const stuPass = () => 'by' + String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
const genDevKey = () => {
  const CS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';   // 去掉 0 O 1 l I
  let s = '';
  for (let i = 0; i < 8; i++) s += CS[Math.floor(Math.random() * CS.length)];
  return s.slice(0, 4) + '-' + s.slice(4);
};

const SUPER = 'super';       // 首位教务：什么都能管，包括账号
const OFFICE = 'office';     // 总教务：教务那摊全管 + 账号管理，唯独动不了首位教务（用户 2026-10-02 定）
const ADMIN = 'admin';       // 教务老师：业务全能，不管账号
const TEACHER = 'teacher';   // 授课老师：只看自己带的班
const BOTH = 'both';         // 教务兼授课：教务那摊 + 自己班的授课那摊，两套都在
const STUDENT = 'student';   // 学生：只看自己的，只能打卡和请假
/* ==5.38== 系统工作号（sys）：巡检脚本 / 看板那台电脑用的「不是人」的号。
   不进 STAFF（isStaff=false → 一切业务写天然 403），pull 单开一条全量只读，
   push 一律拒写。账号只能由 sys_acct / migrate_sys 两条专用路进出，
   doUsers 那边把 sys 账号整个锁死（改/停/删/改密全 403）。 */
const SYS = 'sys';           // 系统工作：只读 pull + 看板，无任何业务写
/* 数据口径上「算教务」的角色：能拿到全部数据、能写全部数据。
   both 也算教务（否则 TA 打开考勤/量化会是一片空），只是不能管账号（看 doUsers）。
   office（总教务）算教务，而且能管账号。 */
const STAFF = [SUPER, OFFICE, ADMIN, BOTH];
/* 建号 / 改身份时允许的身份。super 与 office 都**不在**这里：
     · super 只能有一个 —— 初始化机构时定的，谁也建不出第二个；
     · office 全系统也只准有一个，且只能走 op:'create' 那一条路专门建
       （见 mkUser 的唯一性检查），**改身份改不出来**（见 op:'update' 那道拦）。 */
const ASSIGNABLE = [ADMIN, BOTH, TEACHER, STUDENT];
const normRole = r => (ASSIGNABLE.indexOf(String(r)) >= 0 ? String(r) : TEACHER);
/* 方案A 两个账号管理 action（device_key / reset_password）谁可调：
   主理人 2026-11-15 定的口径 —— office / admin / super 三档教务都行。
   （doUsers 的建号/改档仍只有 super/office，不受这里影响。） */
const ACCT_OPS = [SUPER, OFFICE, ADMIN];

/* ══ 演示 / 看板那一套：只有首位教务看得见 ══
   用户 2026-10-02：「演示教务、演示教务兼老师、看板（办公室那台）……全部只要
   首位教务这个账号看到就可以了。其他教务、其他授课老师、其他学生账号一律不允许
   出现。它仅作为演示和看板专用……也不要出现在名单、签到考勤、作业当中去。」

   为什么除了标记还要认名字：
     · 四个演示号是用 createMany 建的，**老记录里没有 demo 标记**；
     · 看板号是 Board.createAccount() 起的（用户名教务自己填，名字固定「看板（办公室那台）」）。
   所以「演示」开头的名字与那个写死的看板名必须一起认 —— 老账号才盖得住。
   ⚠️ 看板那条要**认全名**，不能只认「看板」两个字：真教务里就有人叫「看板测试教务」，
      只认前缀会把真人一起藏了（tests/board_check.mjs 的账号名当场撞上过）。
   （客户端 Util.isDemoObj 是同一套口径，改这里也要顺带看一眼那边。） */
const DEMO_USERS = ['演示老师', '演示教务', '演示教务兼老师', '演示学生'];
const BOARD_NAME = '看板（办公室那台）';   // Board.createAccount() 里写死的名字
function isDemoAcct(a) {
  if (!a) return false;
  if (a.demo === true || a.board === true) return true;
  if (DEMO_USERS.indexOf(canonUser(a.user || '')) >= 0) return true;
  const nm = String(a.name || '');
  return nm.indexOf('演示') === 0 || nm === BOARD_NAME || nm.indexOf('看板（') === 0;
}
/* 四个演示号「自己」要看得到演示数据 —— 切过去就是为了演一遍，看不见就没意义。
   看板号不在其列：那是摆在走廊的一台公用屏，不该把演示班摆上去。 */
function isPreviewAcct(a) {
  if (!a) return false;
  if (a.board === true) return false;
  if (DEMO_USERS.indexOf(canonUser(a.user || '')) >= 0) return true;
  return String(a.name || '').indexOf('演示') === 0;
}
/* 演示数据（演示班 / 演示学员）的判据。与客户端 isDemoEntity 同一套。 */
function isDemoEntity(o) {
  if (!o) return false;
  if (o.demo === true) return true;
  return o.id === 'cls_demo' || o.id === 'stu_demo';
}
/* 非首位教务、也非演示号的人：把演示班 / 演示学员从共享数据里摘掉再下发。
   客户端本来也会在数据层滤一遍，这里是「连数据都别发给你」—— 名册、考勤、
   作业、统计再怎么绕也拿不到。演示号自己要看得到，所以单独放行。 */
function stripDemo(src) {
  const out = Object.assign({}, src);
  const classes = Array.isArray(src.classes) ? src.classes : [];
  const deadCls = new Set(classes.filter(isDemoEntity).map(c => c.id));
  const dead = x => isDemoEntity(x) || !!(x && deadCls.has(x.classId));
  if (Array.isArray(src.classes))  out.classes  = src.classes.filter(x => !isDemoEntity(x));
  /* 演示班底下的学员一律算演示数据，哪怕他自己没带标记 —— 演示班不该有「真人」 */
  if (Array.isArray(src.students)) out.students = src.students.filter(x => !dead(x));
  return out;
}

/* ── 用户名规则 ──
   汉字和字母数字都行：教务、老师更习惯打自己名字，记拼音反而容易忘。
   输入法常带出全角字符（ｗａｎｇ、１２３），先按 NFKC 折成半角再存，
   否则「ｗａｎｇ」和「wang」会变成两个账号，人自己都分不清用了哪个。
   前后端共用同一套口径：NFKC → 去空格 → 小写。 */
const USER_MIN = 2, USER_MAX = 32;
const USER_RE = /^[\p{Script=Han}a-z0-9_.@\-\u00b7]+$/u;

function canonUser(v) {
  return String(v == null ? '' : v).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/** 合法返回空串，不合法返回一句人话。 */
function userErr(u) {
  const n = [...u].length;          // 按「字」数，不是 UTF-16 长度（汉字别算成两个）
  if (n < USER_MIN || n > USER_MAX) return `用户名需要 ${USER_MIN}-${USER_MAX} 个字`;
  if (!USER_RE.test(u)) return '用户名只能用汉字、字母、数字，或 . _ - @';
  return '';
}

/* 授课老师能读到哪些共享数据。
   值 = 过滤规则：
     'self'      按班级 id 过滤（只留自己带的班）
     'classId'   按记录上的 classId 过滤
     'studentId' 按记录上的 studentId 过滤（先算出自己班的学员集合）
     'own'       只留自己提交的
     null        整份下发（课表、作息、题库、通知这类没有归属的数据）
   没列在这里的键一律不下发 —— 不是界面藏起来，是根本拿不到。 */
const TEACHER_READ = {
  classes:          'self',
  students:         'classId',
  homework:         'clsId',
  exam_scores:      'classId',
  exam_sheets:      'clsId',
  weights:          'studentId',
  records:          'studentId',
  /* ==5.27== 工单整份下发（含学生请假与别人上报的）：授课老师升级「全功能只读视角」，
     协作页工单全景只读看，审批 / 回复仍是教务的活（写回白名单 TEACHER_WRITE 没动 ——
     老师推上来的工单仍然只认自己那条，且状态 / 回复由服务端保留教务的处理结果） */
  tickets:          null,
  periods:          null,
  schedule:         null,
  schedule_archive: null,
  rooms:            null,
  exams:            null,
  exam_draws:       null,   // ==5.27== 只读看抽签结果（种子无个人隐私）
  quant_rules:      null,
  notices:          null,
  /* ==5.30== 统考日期：单标量、无隐私，老师端倒计时（今天页轮播卡）要读它 */
  examDate:         null,
  /* ==5.27== 只读视角新增的三样：班级量化流水（按班，本就无姓名）、限时征集、班干部名单 */
  quant_log:        'clsId',
  gathers:          null,
  officers:         'clsId',
};
/* 按天 / 按次分片的键（att:2026-09-18、night:2026-09-18、hw:{作业id}）。
   这些键里只存 studentId 不存班级，所以统一按「自己班的学员」过滤。
   ==5.27== 只读视角补三样：sign:（打卡记录，实到一览用）、hwchk:（作业交没交登记）、
   gresp:（限时征集的回执，老师看「已回几人」）—— 全部仍只发本班学员的条目。 */
const TEACHER_PREFIX_READ = ['att:', 'night:', 'note:', 'hw:', 'sign:', 'hwchk:', 'gresp:'];
/* 授课老师能写回哪些：自己的工单 + 自己录的今日情况 + 作业提交登记（hw: 前缀） */
const TEACHER_WRITE = ['tickets', 'records'];
/* 只有首位教务能改的东西 */
const SUPER_ONLY_WRITE = ['aiKey'];

/* ══ 学生能读到哪些 ══
   学生是「外人」：整个机构的数据里，只有跟他本人有关的那几行能出去。
   不在下面两张表里的键一律不下发 —— 不是界面藏起来，是根本拿不到。
   值含义同 TEACHER_READ：
     'own'     只留「本人」那一条（students 里 id = 自己的 studentId）
     'ownCls'  只留自己那个班的（记录上写 classId 或 clsId 的都认；
               班级记录本身没有 classId 字段 —— 它就叫 id，所以 id 也认）
     'self'    按记录上的 studentId 过滤
     null      整份下发（课表、作息、通知、新闻这类没有归属的数据） */
const STUDENT_READ = {
  /* 班级记录本身没有 classId 字段（它就叫 id），所以这条规则两个字段都认 */
  classes:      'ownCls',      // 只自己那个班（用来显示班级名）
  students:     'own',         // 只自己这一条
  homework:     'ownCls',      // 本班作业
  exam_sheets:  'ownCls',      // 本班模考场次
  exam_scores:  'self',        // 只有自己的成绩
  exam_draws:   null,          // 抽签种子（学生端靠它本地算出自己的序号）
  periods:      null,          // 作息
  /* ==5.59== 考勤时段（上午 07:50 / 下午 14:50 + 看板切段点）：
     学生端靠它算「现在这一节几点上课」，只含时段名和时间，没有任何个人数据。 */
  att_slots:    null,
  schedule:     null,          // 课表
  rooms:        null,
  exams:        null,          // 考试安排（题库是公开的练声材料）
  notices:      null,          // 公告本来就给大家看
  /* ==5.30== 统考日期：单标量、无隐私，学生端首页轮播卡倒计时要读它 */
  examDate:     null,
  news_cache:   null,          // 每日新闻（教务端拉好，学生只读这一份）
  quant_rules:  null,          // 量化名目（学生端靠它把自己的考勤折成分数）
  /* quant_log 是「班级级」流水：只有 clsId/日期/名目/分值，不含任何姓名，
     所以按班过滤后下发是安全的 —— 学生看得到班级总分，看不到是谁被扣的。 */
  quant_log:    'ownCls',
  /* ==VoxOS 10.22== 个人加扣分（主理人 2026-12-07：教务在学员档案里给某人加/扣分，
     只记个人、不动班分）。它与 quant_log 是两条账：quant_log 按班、quant_log 里没有姓名，
     它按人、只有本人那几条该出去。学生端「我的档案」要看自己的加减分流水。
     授课老师那边没列（TEACHER_READ 里没有它）—— 老师只读视角暂时不需要，
     真要看再往 TEACHER_READ 加 studentId 一条即可。 */
  stu_quant:    'self',
  records:      'self',        // 老师写给本人的评语与今日情况
  /* ==5.71== 体重：只发本人那几条（主理人 2026-11-25「把体重数据也同步给学生们」）。
     教务在学员档案里记的体重曲线，学生端「我的档案」要能自己看趋势。
     只读 —— 学生端没有写入口，sanitizeStudent 的白名单里也没有 weights。 */
  weights:      'self',
  tickets:      'self',        // 只看到自己提交的请假（看得到处理结果，改不了）
  gathers:      null,          // 限时征集：教务发起的，全体学生都能看到
  /* 班干部名单：只发自己那个班的。学生端靠它判断「我是不是班干部」——
     是的话「本班量化」页放开看全班，作业页也能替全班登记（见 filterForStudent）。 */
  officers:     'ownCls',
};
/* 按天 / 按次分片的键：全部只留本人那几条 */
const STUDENT_PREFIX_SELF = ['att:', 'sign:', 'night:', 'hw:', 'hwchk:', 'gresp:'];
/* 学生能写回哪些（服务端强制，前端隐藏不算数）：
     sign:{日期}  —— 打卡，一人一条，服务端盖时间戳与判定
     tickets      —— 只能新增本人的请假工单，且状态只能是 open（批准权在教务） */
const STUDENT_WRITE_PREFIX = ['sign:', 'gresp:'];
/* 打卡判定用的配置。坐标（lat/lng）不下发给学生 —— 学生不需要知道校区在哪。 */
  /* ==5.59== 打卡只剩「跟随作息 / 自定义时间」两种口径：学生端要能自己算出现在
     这一节上课时间（上午 07:50 / 下午 14:50），所以 customStart 也要下发。 */
const SIGN_RULE_PUBLIC = ['startAt', 'lateAfter', 'windowBefore', 'windowAfter', 'mode', 'pid', 'customStart'];

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/* ══════════ 应用层 gzip（==12.11==）══════════
   实测：EdgeOne 会给静态资源做 brotli（1.4MB 的 index.html 出网 452KB），
   但**边缘函数的响应原样透传** —— `pull` 的全量包 927,487 字节明文出网。
   手机端单请求超时 20 秒，900KB 常常拉不完 → 一直「同步中」（主理人 2026-12-11 报）。
   这里把大包 gzip 完再 base64 塞进 {_gz:1,gz:'…'}，客户端 Auth.call 一处解压；
   CDN / 代理完全不参与，行为确定，也不怕中间层再压一遍。
   请求方向同理：客户端超 32KB 的包先压，这里解。 */
function b64FromU8(u8){
  let s = '';
  const CH = 0x8000;                       // 分块，别一次性铺开几万个参数字符
  for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return btoa(s);
}
function u8FromB64(b){
  const s = atob(b);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}
/* ⚠️ 不要用 Blob([str]).stream()：EdgeOne 的运行时会抛 `TypeError: Param's Type Invalid`
   （2026-12-11 gztest 实测）。改成 `new Response(str).body` 起流，这条是纯标准 ReadableStream。 */
async function gzipB64(str){
  const cs = new CompressionStream('gzip');
  const ab = await new Response(new Response(str).body.pipeThrough(cs)).arrayBuffer();
  return b64FromU8(new Uint8Array(ab));
}
async function gunzipB64(b64){
  const ds = new DecompressionStream('gzip');
  const ab = await new Response(new Response(u8FromB64(b64)).body.pipeThrough(ds)).arrayBuffer();
  return new TextDecoder().decode(ab);
}
/* 大响应走压缩；压不动（太小 / 压完反而更大）就退回明文。解开失败也不能让客户端拿不到数据。 */
async function jsonGz(obj, status = 200){
  const str = JSON.stringify(obj);
  try {
    if (str.length > 3000){
      const gz = await gzipB64(str);
      if (gz.length < str.length * 0.85)
        return new Response(JSON.stringify({ _gz: 1, gz }), {
          status, headers: { 'content-type': 'application/json; charset=utf-8' },
        });
    }
  } catch (e) { /* 平台没有 CompressionStream 就照旧明文 */ }
  return json(obj, status);
}

function store() {
  return getStore({ name: 'dashboard', consistency: 'strong' });
}

const enc = s => new TextEncoder().encode(s);

async function hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', enc(s));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey(
    'raw', enc(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc(msg));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function randHex(n = 16) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a).map(b => b.toString(16).padStart(2, '0')).join('');
}

function b64url(str) {
  const bytes = enc(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s) {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(p + '='.repeat((4 - (p.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/* ── 与前端 Store.mergeList 同一套规则：按 id 取修改时间更新的那条 ── */
function mergeList(a, b) {
  const m = new Map();
  for (const it of [...(a || []), ...(b || [])]) {
    if (!it || !it.id) continue;
    const prev = m.get(it.id);
    if (!prev || (it._u || 0) > (prev._u || 0)) m.set(it.id, it);
  }
  return Array.from(m.values());
}

/* ==10.24== 墓碑回收：软删记录（_d）留 30 天就够 —— 各端这么多天里至少同步过一次。
   超过 30 天的墓碑只占体积、没有任何合并价值（前端 Store.list 也按同一个 30 天在清）。
   2026-12-08 实测：quant_log 里躺着 904 条墓碑、约 40KB，正是把整包顶到 716,800 上限的主力之一。 */
const TOMB_TTL = 30 * 864e5;
function dropOldTombs(arr) {
  if (!Array.isArray(arr)) return arr;
  const cut = Date.now() - TOMB_TTL;
  return arr.filter(it => !(it && it._d && (it._u || 0) < cut));
}

/* 配置类单值：客户端传了就以客户端为准。
   打卡设置是教务在「打卡管理」里改的，改完必须立刻生效；
   走「服务端没有才写入」的老规矩的话，第一次存进去之后就再也改不动了。
   ⚠️ 学生的写白名单里没有这些，所以这条路只有教务走得通。
   ==5.30== examDate（统考日期）加入：教务在「考试/模考」页改，全端倒计时跟着同步。 */
const OVERWRITE_KEYS = ['sign_rules', 'examDate'];

function mergeAll(server, client) {
  const out = Object.assign({}, server || {});
  for (const [k, cv] of Object.entries(client || {})) {
    if (k.startsWith('_')) continue;
    if (OVERWRITE_KEYS.includes(k)) { out[k] = cv; continue; }
    const sv = out[k];
    if (Array.isArray(cv)) out[k] = mergeList(Array.isArray(sv) ? sv : [], cv);
    else if (sv === undefined || sv === null) out[k] = cv;
  }
  /* ==10.24== 整包扫一遍，把过期墓碑回收掉（这一步不改变任何「活记录」，
     只让 org/data 别再被历史删除记录越撑越大）。 */
  for (const k of Object.keys(out)) if (Array.isArray(out[k])) out[k] = dropOldTombs(out[k]);
  return out;
}

async function secret(s) {
  let v = await s.get('sys/secret', { type: 'json' });
  if (!v || !v.k) {
    v = { k: randHex(32) };
    await s.setJSON('sys/secret', v);
  }
  return v.k;
}

async function uidIndex(s) {
  const idx = (await s.get('sys/users', { type: 'json' })) || { ids: [] };
  if (!Array.isArray(idx.ids)) idx.ids = [];
  if (!idx.recs || typeof idx.recs !== 'object') idx.recs = {};
  return idx;
}

/* ==5.51== 轻量账号摘要（users:list-light 的数据源）──
   起因：2026-11-22 全站体检实锤「学生账号」页在生产要 85 秒且一行不出 ——
   list 是 N+1：先读 sys/users 拿 51 个 uid，再逐条 get auth/*，平台读
   22~35 秒时会一次串成 20 分钟。摘要把列表要用的字段随索引一起存，
   list-light 一次 get 就够；摘要里**不含** salt/hash，也不含密码。
   摘要与 auth 记录同步点：建号 / 改名改身份 / 停用 / 删除 / 补挂 / 迁移。
   对不上（老数据没有 recs、或条数不等）时 list-light 自己重建一次并写回。 */
function lightOf(a, uid) {
  return {
    id: uid, user: a.user || '', name: a.name || a.user || '',
    role: a.role || TEACHER,
    active: a.active !== false,
    studentId: a.studentId || '',
    classIds: Array.isArray(a.classIds) ? a.classIds : [],
    createdAt: a.createdAt || 0,
    sysProtected: a.sysProtected === true,
    demo: a.demo === true, board: a.board === true,
  };
}
function idxPut(idx, a, uid) {
  if (!idx || !a || !uid) return;
  if (!idx.recs) idx.recs = {};
  idx.recs[uid] = lightOf(a, uid);
}
function idxDel(idx, uid) {
  if (idx && idx.recs) delete idx.recs[uid];
}

async function profileOf(auth, uid, user) {
  return {
    id: uid,
    user,
    name: auth.name || user,
    role: auth.role,
    classIds: Array.isArray(auth.classIds) ? auth.classIds : [],
    /* 学生账号挂在哪个学员档案上。学生端所有「只看自己的」都靠这个字段。 */
    studentId: auth.studentId || '',
    isSuper: auth.role === SUPER,
    isOffice: auth.role === OFFICE,
    isStaff: STAFF.includes(auth.role),
    /* ==5.38== 系统工作号：前端据此走「只进看板 + 设置最低配」的那套界面 */
    isSys: auth.role === SYS,
    isStudent: auth.role === STUDENT,
    /* 看板专用号（Board.createAccount 建的那个）—— 只有它走「多设备」那一套，见 dev 动作 */
    board: auth.board === true,
  };
}

/* ── 首位教务的对外身份卡 ──
   学生端用它认人：通知、抽签、评语落款上，**只有这一位**显示成「学管办公室」，
   别的老师/教务一律真名（用户 2026-10-01 明确要求，之前是「除自己外全遮」，打回）。
   为什么要整张卡（id + 姓名）一起发：
     · 抽签记录里只有名字、没有 id —— 光比 id 认不出它，老记录全漏；
     · 光比名字又是瞎猜，教务里重名就错了。两样都给，学生端才判得准。
   org/owner 是初始化这个机构那一刻写下的（见 doLogin），
   而且服务端本来就不许改首位教务的账号（见 doUsers），所以它盖完就不会再变。
   只发 id 与姓名，用户名、角色一概不出去。 */
async function ownerCard(s) {
  const o = (await s.get('org/owner', { type: 'json' })) || null;
  return (o && o.id) ? { id: o.id, name: o.name || o.user || '' } : null;
}

async function makeToken(s, p) {
  const payload = b64url(JSON.stringify({ u: p.id, r: p.role, e: Date.now() + SESSION_MS }));
  return payload + '.' + (await hmacHex(await secret(s), payload));
}

/** 校验令牌 → 返回最新 profile（角色/带班以服务端为准，改完立刻生效） */
async function verify(s, token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') < 0) return null;
  const [payload, sig] = token.split('.');
  const good = await hmacHex(await secret(s), payload);
  if (sig !== good) return null;
  let p;
  try { p = JSON.parse(unb64url(payload)); } catch { return null; }
  if (!p || !p.u || !p.e || p.e < Date.now()) return null;
  const auth = await s.get(`auth/${p.u}`, { type: 'json' });
  if (!auth || auth.active === false) return null;
  return profileOf(auth, p.u, auth.user || p.u);
}

/** 自己班的学员 id 集合（老师写回时校验归属用） */
function myStudentIds(shared, me) {
  const ids = new Set(me.classIds || []);
  return new Set((((shared || {}).students) || []).filter(x => ids.has(x.classId)).map(x => x.id));
}

/* ── 学生：只下发「跟本人有关」的那几行 ──
   这是整套学生端最要紧的一处。名册、量化流水、AI key、账号列表一律拿不到；
   别人的考勤、作业、成绩、体重、评语也一律拿不到。 */
function filterForStudent(src, me) {
  const sid = me.studentId || '';
  const allStu = Array.isArray(src.students) ? src.students : [];
  const stu = allStu.find(x => x && x.id === sid);
  const clsId = stu ? stu.classId : '';
  /* 班干部（教务在名册里指定的）多给两样：本班同学的「id + 姓名」、
     以及本班那几条作业的提交登记（他要替全班录）。
     别的照旧不给 —— 考勤、成绩、评语、体重、别人的请假还是只看自己。 */
  const officers = Array.isArray(src.officers) ? src.officers : [];
  /* ==5.78== 判班干部不再要求「职务名非空」。
     主理人 2026-11-27：「班委依旧没有统计的入口，并不是时间的原因」。
     现场最可能的一种：教务在名册里选了人，但职务名那一栏没填/没存上 →
     以前这里 `&& o.title` 判否 → 整个班委权限失效、入口凭空不见，
     而界面上「已指定」的样子看起来完全正常，谁也查不出原因。
     现在：只要 officers 里那一行指定了这位学员，就算班干部；
     职务名只用于显示（空的话前端显示「班委」）。教务端照旧会提醒去补名字。 */
  const amOfficer = !!(clsId && officers.some(o => o && o.studentId === sid));
  const clsStuIds = amOfficer ? new Set(allStu.filter(x => x && x.classId === clsId).map(x => x.id)) : null;
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (k.charAt(0) === '_') continue;
    // 按天/按次分片的键：只留本人（作业登记是例外，见上）
    if (STUDENT_PREFIX_SELF.some(p => k.indexOf(p) === 0)) {
      if (amOfficer && k.indexOf('hw:') === 0)
        out[k] = Array.isArray(v) ? v.filter(x => x && clsStuIds.has(x.studentId)) : v;
      else
        out[k] = Array.isArray(v) ? v.filter(x => x && x.studentId === sid) : v;
      continue;
    }
    if (k === 'sign_rules') {                 // 打卡设置：给时间规则，不给校区坐标
      const r = v && typeof v === 'object' ? v : {};
      const pub = {};
      for (const f of SIGN_RULE_PUBLIC) if (r[f] !== undefined) pub[f] = r[f];
      out[k] = pub;
      continue;
    }
    if (!(k in STUDENT_READ)) continue;
    const rule = STUDENT_READ[k];
    if (rule === null || !Array.isArray(v)) { out[k] = v; continue; }
    /* 学员名单是最敏感的一条：班干部拿到的是「本班同学的 id + 姓名」，
       每个对象只截三个字段下发 —— 别的任何字段都不出去。 */
    if (k === 'students'){
      out[k] = amOfficer
        ? v.filter(x => x && x.classId === clsId).map(x => ({ id: x.id, name: x.name, classId: x.classId }))
        : v.filter(x => (x && x.id) === sid);
      continue;
    }
    if (rule === 'own')         out[k] = v.filter(x => (x && x.id) === sid);
    /* ⚠️ 三个字段都要认：classes 记录本身就叫 id、作业/班干部/模考场次写的是 clsId、
        少数记录写 classId。原先只认 classId 和 id —— 于是「本班作业」「本班班干部名单」
        「本班模考场次」这三样一条都发不到学生端（记录里明明有 clsId 却对不上），
        班干部权限因此整个失效。多认一个 clsId 只会**多留下真正属于本班的那些**，
        不会碰别班的数据。 */
    else if (rule === 'ownCls') out[k] = clsId ? v.filter(x => x && (x.classId === clsId || x.clsId === clsId || x.id === clsId)) : [];
    else if (rule === 'self')   out[k] = v.filter(x => x && x.studentId === sid);
    else                        out[k] = v;
  }
  return out;
}

/* ── 授课老师：只下发自己班的班级/学员/考勤/作业/过关/成绩/体重/评语，加自己提的工单 ── */
function filterShared(shared, me) {
  const src = shared || {};
  /* ==5.38== 系统工作号：全量只读（同首位教务的取数口径，但不给任何写路）。
     巡检脚本要核对全库、看板屏要打卡码/考勤/课表，两样都得是全量；
     「只读」由 sanitizePush 那边钉死（sys 一律拒写），这里只管读。 */
  if (me.role === SYS) return src;
  /* 教务（含教务兼授课、总教务）：全量。但演示班 / 演示学员是系统自用的东西 ——
     除了首位教务和演示号自己，别人的设备上根本不该出现（见 stripDemo）。
     总教务也是「别人」：他看不到演示与看板那一套（用户 2026-10-02 定）。 */
  if (me.isStaff) return (me.role === SUPER || isPreviewAcct(me)) ? src : stripDemo(src);
  if (me.role === STUDENT) return filterForStudent(src, me);
  const ids = new Set(me.classIds || []);
  const stuIds = myStudentIds(src, me);
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (k.charAt(0) === '_') continue;
    // 按天/按次分片的键：只留自己班学员的那些条
    if (TEACHER_PREFIX_READ.some(p => k.indexOf(p) === 0)) {
      out[k] = Array.isArray(v) ? v.filter(x => x && stuIds.has(x.studentId)) : v;
      continue;
    }
    /* 打卡设置：跟学生一样只给公开字段（不给校区坐标）——老师只读看规则用 */
    if (k === 'sign_rules') {
      const r = v && typeof v === 'object' ? v : {};
      const pub = {};
      for (const f of SIGN_RULE_PUBLIC) if (r[f] !== undefined) pub[f] = r[f];
      out[k] = pub;
      continue;
    }
    if (!(k in TEACHER_READ)) continue;
    const rule = TEACHER_READ[k];
    if (rule === null || !Array.isArray(v)) { out[k] = v; continue; }
    if (rule === 'self')            out[k] = v.filter(c => ids.has(c.id));
    /* ==5.27== tickets 改为 null 整份下发（见 TEACHER_READ 注释），own 分支保留给别的键 */
    else if (rule === 'own')        out[k] = v.filter(t => t.userId === me.id && t.type !== '学生请假');
    else if (rule === 'classId')    out[k] = v.filter(x => ids.has(x.classId));
    else if (rule === 'clsId')      out[k] = v.filter(x => ids.has(x.clsId));
    else if (rule === 'studentId')  out[k] = v.filter(x => stuIds.has(x.studentId));
    else                            out[k] = v;
  }
  return out;
}

/* ── 作业提交登记（hw:{作业id}）──
   老师在「录入今日情况」里点「交了 / 没交」，写的就是这一份，
   量化分才准。只认自己班的学生；取消勾选要带着墓碑一起上传，
   否则另一台设备拉回来会把它复活。 */
function sanitizeHw(src, server, stuIds) {
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (k.indexOf('hw:') !== 0 || !Array.isArray(v)) continue;
    const srvById = new Map((Array.isArray(server[k]) ? server[k] : []).map(x => [x.id, x]));
    const keep = [];
    for (const item of v) {
      if (!item || !item.id) continue;
      if (item._d){
        const prev = srvById.get(item.id);
        if (prev && stuIds.has(prev.studentId)) keep.push(item);
      } else if (stuIds.has(item.studentId)){
        keep.push(item);
      }
    }
    if (keep.length) out[k] = keep;
  }
  return out;
}

/* ── 学生写回白名单：只有打卡和本人请假两条路 ──
   这是「学生端会不会把教务的数据冲掉」的唯一防线，必须放在最前面：
   学生的 isStaff 是 false，不先拦住就会掉进授课老师那一支，那支是按班级放行的。 */
function sanitizeStudent(src, me, server) {
  const sid = me.studentId || '';
  const out = {};

  /* 班干部：教务在名册里指定的那几位，可以替全班录作业完成情况（写 hw:{作业id}）。
     只认本班学员的条目，别的照旧一概拦掉；顺手盖上「是谁录的」，教务后台能回查。 */
  const allStu = Array.isArray(server.students) ? server.students : [];
  const myStu = allStu.find(x => x && x.id === sid);
  const myCls = myStu ? myStu.classId : '';
  const offs = Array.isArray(server.officers) ? server.officers : [];
  const amOfficer = !!(myCls && offs.some(o => o && o.studentId === sid));   /* ==5.78== 同上：职务名不作门槛 */
  const clsStuIds = new Set(allStu.filter(x => x && x.classId === myCls).map(x => x.id));

  /* 打卡：一人一天一条，id 由服务端定成 studentId，
     时间戳与判定也是服务端盖的 —— 前端改本地时间改不动它 */
  for (const [k, v] of Object.entries(src)) {
    /* 班干部录作业 */
    if (amOfficer && k.indexOf('hw:') === 0){
      if (!Array.isArray(v)) continue;
      /* ==5.78== 「质量完成」只有教务能评，班委只能点「已提交」。
         班委把 ok（质量）字段一起传上来的一律剥掉，服务端说了算。 */
      const keep = v.filter(x => x && x.id && (x._d || clsStuIds.has(x.studentId)))
                    .map(x => { const o = Object.assign({}, x, { by: me.name, byId: me.id }); delete o.ok; return o; });
      if (keep.length) out[k] = keep;
      continue;
    }
    if (!STUDENT_WRITE_PREFIX.some(p => k.indexOf(p) === 0)) continue;
    if (!Array.isArray(v)) continue;
    const prev = (Array.isArray(server[k]) ? server[k] : []).find(x => x && x.id === sid);
    const mine = v.filter(x => x && (x.id === sid || !x.id));
    if (!mine.length) continue;
    const it = Object.assign({}, mine[mine.length - 1]);
    it.id = sid;
    it.studentId = sid;
    it.userId = me.id;
    /* 这几个字段只有服务端能定：学生伪造「正常」是无效的 */
    if (prev) {
      for (const f of ['at', 'status', 'lateMin', 'dist', 'way', 'by']) if (prev[f] !== undefined) it[f] = prev[f];
    }
    out[k] = [it];
  }

  /* 限时征集的回应：盖上本人姓名与服务端时间，便于教务核验是否按时提交 */
  for (const k of Object.keys(out)) {
    if (k.indexOf('gresp:') !== 0) continue;
    out[k] = out[k].map(x => Object.assign({}, x, { name: me.name, at: Date.now() }));
  }

  /* 请假：只能新增本人的，且状态只能是待处理 —— 批准权在教务手上。
     学生偷偷把 status 改成 done 也一样会被这里按回 open。 */
  const serverTk = new Map((server.tickets || []).map(t => [t.id, t]));
  const mine = [];
  for (const t of (src.tickets || [])) {
    if (!t || !t.id) continue;
    if (t.studentId && t.studentId !== sid) continue;
    const prev = serverTk.get(t.id);
    if (prev && prev.studentId && prev.studentId !== sid) continue;   // 别人的工单碰不得
    const item = Object.assign({}, t, {
      studentId: sid, userId: me.id, userName: me.name,
      createdAt: (prev && prev.createdAt) || t.createdAt || Date.now(),
    });
    if (prev) {                       // 已存在的工单：处理状态一律以教务那边为准
      item.status = prev.status === undefined ? 'open' : prev.status;
      if (prev.reply !== undefined) item.reply = prev.reply;
      if (prev.repliedAt !== undefined) item.repliedAt = prev.repliedAt;
      if (prev.kind !== undefined) item.kind = prev.kind;
    } else {
      item.status = 'open';
    }
    mine.push(item);
  }
  if (mine.length) out.tickets = mine;

  return out;
}

/* ── 写回白名单：老师只能提交自己的工单和自己录的今日情况；次位教务改不了首位教务的东西 ── */
function sanitizePush(shared, me, serverShared) {
  const src = shared || {};
  /* ==5.38== 系统工作号：一个字节都不许写。不回 403 而是静默丢弃 ——
     看板屏与巡检脚本的前台会自动 push，回 403 会让那块屏天天弹「同步失败」；
     这里丢弃即「写不进去」，防线与 403 等效（测试断言：push 后服务端数据不变）。 */
  if (me.role === SYS) return {};
  if (me.role === STUDENT) return sanitizeStudent(src, me, serverShared || {});
  if (me.isStaff) {
    const out = Object.assign({}, src);
    /* 身份卡只由服务端下发（ownerCard），客户端谁都不用写、也写不进来：
       一旦让本机的旧副本同步上去，org/data 里就会存下一张永远不更新的死卡。 */
    delete out.owner;
    if (me.role !== SUPER) for (const k of SUPER_ONLY_WRITE) delete out[k];
    /* ==5.38== 「系统保护」学员（巡检探针号挂的档案）删不掉：
       名册本地删了也只是软删（_d 墓碑），这里把墓碑拦在服务端门外，
       服务器上的档案永远活着 —— 前端 delStu 也拦，这是第二道锁。 */
    if (Array.isArray(out.students)) {
      const srvStu = new Map((Array.isArray(serverShared.students) ? serverShared.students : []).map(x => [x && x.id, x]));
      out.students = out.students.filter(x => {
        if (!(x && x._d && x.id)) return true;
        const srv = srvStu.get(x.id);
        return !(srv && srv.sysProtected === true);
      });
    }
    return out;
  }

  const server = serverShared || {};
  const stuIds = myStudentIds(server, me);

  /* 工单：只认自己的，别人的一律丢弃；
     提交人身份由服务端盖章（前端伪造没用）；
     工单的处理状态只有教务能改，老师重复提交时保留教务那边的处理结果 */
  const serverTickets = new Map((server.tickets || []).map(t => [t.id, t]));
  const mine = [];
  for (const tk of (src.tickets || [])) {
    if (!tk || !tk.id) continue;
    if (tk.userId && tk.userId !== me.id) continue;
    const prev = serverTickets.get(tk.id);
    const item = Object.assign({}, tk, { userId: me.id, userName: me.name });
    if (prev) {
      item.status = prev.status === undefined ? 'open' : prev.status;
      if (prev.reply !== undefined) item.reply = prev.reply;
      if (prev.repliedAt !== undefined) item.repliedAt = prev.repliedAt;
    } else {
      item.status = 'open';
      item.createdAt = item.createdAt || Date.now();
    }
    mine.push(item);
  }

  /* 今日情况：只能录自己班的学生；提交人由服务端盖章；
     已经由别人录过的那条不能覆盖（免得两位老师互相擦掉对方的记录） */
  const serverRecs = new Map((server.records || []).map(r => [r.id, r]));
  const myRecs = [];
  for (const r of (src.records || [])) {
    if (!r || !r.id) continue;
    if (!stuIds.has(r.studentId)) continue;
    const prev = serverRecs.get(r.id);
    if (prev && prev.byId && prev.byId !== me.id) continue;
    if (r.byId && r.byId !== me.id) continue;
    myRecs.push(Object.assign({}, r, { byId: me.id, byName: me.name }));
  }

  const out = {};
  for (const k of TEACHER_WRITE) {
    if (k === 'tickets') out[k] = mine;
    if (k === 'records') out[k] = myRecs;
  }
  Object.assign(out, sanitizeHw(src, server, stuIds));
  return out;
}

/* ── 登录 / 首次初始化 ── */
/* ── 看板号的设备登记 ──────────────────────────────────────────────
   看板号（board:true）是摆在办公室 / 走廊那块公用屏上的号，跟学生号不一样：
     · 允许多台设备同时登（上限 BOARD_DEV_LIMIT），一台屏一个浏览器窗口；
     · 不要密钥 —— 它本来就是给「多台屏」用的；
     · 但也不许无限扩散：登记满了，下一台就进不来。
   判定全在服务端；客户端只负责把「满了」那句话摆出来（见 Board.enter）。
   释放：首位教务 / 总教务在设置页「看板端」卡里点一次「释放看板设备」，登记清零、重新来过。 */
const BOARD_DEV_LIMIT = 5;

async function boardDev(s, me, dev, body) {
  const cur = (await s.get('sys/bddev', { type: 'json' })) || { devs: [] };
  const devs = Array.isArray(cur.devs) ? cur.devs.filter(x => typeof x === 'string').slice(0, 64) : [];
  if (devs.indexOf(dev) >= 0) {
    return json({ ok: true, bound: true, devs: devs.length, limit: BOARD_DEV_LIMIT });
  }
  if (devs.length >= BOARD_DEV_LIMIT) {
    /* 满了：不进也不挤 —— 挤掉的话这块屏下一天还能自己回来，等于没有上限。
       要腾位置，教务在设置页点一次「释放看板设备」。 */
    return json({ ok: false, full: true, devs: devs.length, limit: BOARD_DEV_LIMIT });
  }
  devs.push(dev);
  await s.setJSON('sys/bddev', { devs });
  return json({ ok: true, bound: true, devs: devs.length, limit: BOARD_DEV_LIMIT,
                first: devs.length === 1 });
}

async function doLogin(s, body) {
  const user = canonUser(body.user);
  const pass = String(body.pass || '');
  const bad = userErr(user);
  if (bad) return json({ error: bad }, 400);
  if (pass.length < STUDENT_MIN_PASS) return json({ error: `密码至少 ${STUDENT_MIN_PASS} 位` }, 400);

  const uid = await hex('u|' + user);
  const kAuth = `auth/${uid}`;
  const kRate = `rate/${uid}`;

  /* ==5.82== 限流只是「防爆破」的附加保护，不能让它把正常登录挡在门外。
     2026-11-28 现场：EdgeOne 的 KV 对**不存在的键**开始返回 403 AccessDenied
     （COS 里没有 ListBucket 权限时，缺对象就是 403 而不是 404），
     而 `rate/{uid}` 只在「密码输错过」之后才写过 —— 绝大多数账号这个键根本不存在，
     于是每一次登录都在这一行抛 500：用户看到的是「服务出错 + 一串 XML」。
     读不到就按「没有失败记录」放行，写不进去也不影响登录。 */
  let rate = { n: 0, until: 0 };
  try { rate = (await s.get(kRate, { type: 'json' })) || rate; } catch (e) { /* 缺键/平台抽风：当作没记录 */ }
  const now = Date.now();
  if (rate.until && now < rate.until) {
    const mins = Math.ceil((rate.until - now) / 60000);
    return json({ error: `密码错误次数过多，请 ${mins} 分钟后再试` }, 429);
  }

  let auth = await s.get(kAuth, { type: 'json' });
  const owner = await s.get('org/owner', { type: 'json' });
  let created = false;

  if (!auth) {
    /* 还没有第一位教务 → 这一枪就是首次初始化，创建超级教务 */
    if (owner) return json({ error: 'NO_ACCOUNT' }, 404);
    const salt = randHex(16);
    auth = {
      salt, hash: await hex(pass + '|' + salt),
      role: SUPER, name: user, classIds: [], active: true,
      user, createdAt: now,
    };
    await s.setJSON(kAuth, auth);
    await s.setJSON('org/owner', { id: uid, user, name: auth.name, createdAt: now });
    const idx = await uidIndex(s);
    if (!idx.ids.includes(uid)) { idx.ids.push(uid); }
    idxPut(idx, auth, uid);
    await s.setJSON('sys/users', idx);
    created = true;
  } else {
    /* 老版本（v1）的账号没有角色 → 迁移成首位教务，并把老数据搬进机构共享区 */
    if (!auth.role) {
      auth.role = SUPER;
      auth.name = auth.name || auth.user || user;
      auth.user = auth.user || user;
      auth.active = auth.active !== false;
      if (!Array.isArray(auth.classIds)) auth.classIds = [];
      await s.setJSON(kAuth, auth);
      if (!(await s.get('org/data', { type: 'json' }))) {
        const legacy = await s.get(`data/${uid}`, { type: 'json' });
        if (legacy) await s.setJSON('org/data', legacy);
      }
    }
    if (!owner) await s.setJSON('org/owner', { id: uid, user: auth.user || user, name: auth.name, createdAt: auth.createdAt || now });

    const h = await hex(pass + '|' + auth.salt);
    if (h !== auth.hash) {
      const n = (rate.n || 0) + 1;
      /* ==5.82== 记不上失败次数也不能让登录报错（同上的平台 403 背景） */
      try { await s.setJSON(kRate, { n, until: n >= MAX_FAIL ? now + LOCK_MS : 0 }); } catch (e) { /* 忽略 */ }
      const left = MAX_FAIL - n;
      return json({ error: left > 0 ? `密码不对，还能试 ${left} 次` : '密码错误次数过多，已锁定 5 分钟' }, 401);
    }
  }

  if (auth.active === false) return json({ error: '这个账号已被停用，请联系教务' }, 403);
  if (rate.n){ try { await s.setJSON(kRate, { n: 0, until: 0 }); } catch (e) { /* 忽略 */ } }

  /* 自愈：老版本迁移过来的账号不在索引里，登录时补上，否则教务看不到它。
     ==5.51== 摘要只在「缺这条」时补 —— 每次登录都写 sys/users 会在早高峰
     几十个学生同时登录时抢同一个键，没必要。 */
  const idx = await uidIndex(s);
  const missing = !idx.ids.includes(uid) || !idx.recs[uid];
  if (!idx.ids.includes(uid)) idx.ids.push(uid);
  if (missing){
    idxPut(idx, auth, uid);
    await s.setJSON('sys/users', idx);
  }

  const me = await profileOf(auth, uid, auth.user || user);
  return json({ ok: true, created, token: await makeToken(s, me), profile: me });
}

/* ══ 学生打卡：时间、距离、迟到全部由服务端定 ══
   学生改手机时间、故意断网，在这里都骗不过去 —— 判定用的是服务端的钟。 */

/** 服务端可能在 UTC 时区，一切按北京时间算（教务在中国的机构） */
const CN_OFFSET = 8 * 3600 * 1000;
function cnParts(ts) {
  const d = new Date(ts + CN_OFFSET);
  return {
    date: d.toISOString().slice(0, 10),
    min: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}
function hm2min(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}
/* ==5.59== 打卡该记到哪个考勤时段：按「打卡那一刻」的钟点判，不再看教务上次手动选了哪一项。
   根因（2026-11-23 主理人报「下午打的卡还算上午」）：以前 pid 直接取 sign_rules.pid，
   中午没人去把「上午」切成「下午」，下午所有签到都写进上午那条考勤，看板永远显示上午。
   现在 ① pid='custom'（自定义时间）→ 开始时间用 customStart，时段仍按钟点归；
        ② 其余（含老的 'am'/'pm'）→ 开始时间取该时段作息里的 start，时段按钟点归。 */
function slotByClock(slots, min) {
  const list = (Array.isArray(slots) ? slots : [])
    .filter(s => s && !s._d)
    .map(s => ({ s, a: hm2min(s.boardFrom || s.start), b: hm2min(s.boardTo || s.end) }))
    .filter(x => x.a !== null)
    .sort((x, y) => x.a - y.a);
  if (!list.length) return null;
  let prev = list[0].s;
  for (const x of list){
    if (min >= x.a) prev = x.s;
    if (min >= x.a && (x.b === null || min < x.b)) return x.s;
  }
  return prev;
}
function effSign(rules, slots, min){
  const r = rules || {};
  const live = (Array.isArray(slots) ? slots : []).filter(s => s && !s._d);
  const slot = slotByClock(live, min);
  const isCustom = r.pid === 'custom';
  const pid = (slot && slot.id)
    || (r.pid && r.pid !== 'custom' && live.some(s => s.id === r.pid) ? r.pid : '')
    || (live[0] && live[0].id) || 'am';
  const startAt = isCustom
    ? (hm2min(r.customStart) !== null ? r.customStart : r.startAt)
    : ((slot && slot.start) || r.startAt || null);
  return { pid, startAt: startAt || null, mode: isCustom ? 'custom' : 'auto' };
}
/** 两点直线距离（米）。教务采集的坐标和学生上报的都来自浏览器原生接口，同属 WGS-84，可直接算 */
function distM(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/* ── 动态码：**只有一种**，6 位、30 秒一换 ──
   码由服务端密钥派生（HMAC），学生端算不出下一个半分钟的码，
   所以「人在宿舍让同学代打」这条堵在这里。

   为什么把「教务自设的固定码」去掉了（2026-09-29）：
   固定码一节课不变，只要有一个学生把码发到群里，别人在宿舍也能打。
   现在两样东西都是动态的 —— 屏幕上的数字和二维码里编的数，同一枚、30 秒一换，
   二维码下面带倒计时。学生要打卡只有两条路：当场扫、或是当场抄。
   （顺带把位数钉死成 6 位：以前固定码可长可短，4/6/8 位混着来，
     字号要跟着伸缩、学生也不知道该输几位。）

   ==5.28== 换码周期 60 秒 → 30 秒（主理人 2026-11-11 拍板）：
   截屏/拍视频转发的窗口再砍一半 —— 前一秒截的图，后半分钟就作废。

   码只是「第二道」—— 第一道是定位。人在校区外打了也只会记成「待核」。
   向前兼容：上一窗口的码也认（学生抄完到按下去可能刚好跨过换码点）。 */
const CODE_WINDOW_MS = 30000;
const CODE_LEN = 6;
async function codeAt(sec, slot) {
  const h = await hmacHex(sec, 'signcode|' + slot);
  return String(parseInt(h.slice(0, 8), 16) % Math.pow(10, CODE_LEN)).padStart(CODE_LEN, '0');
}
async function codeOK(sec, code, ts) {
  return (await codeCheck(sec, code, ts)) === 'ok';
}
/* ==5.26== 走查 Y3：把「输错了」和「过期了」分开 ——
   当前窗 / 上一窗都认（codeOK 原语义）；再往前 4 个窗（1~2.5 分钟前的旧码）认得出是过期；
   全都对不上才是真的输错。学生看到的提示从此不再是含糊的一句「过期了」。
   （==5.28== 换码窗缩到 30 秒后，「往前 4 个窗」覆盖的是 60~150 秒前。） */
async function codeCheck(sec, code, ts, extraOk = 1) {
  const want = String(code == null ? '' : code).trim();
  if (!want) return 'bad';
  if (!new RegExp('^\\d{' + CODE_LEN + '}$').test(want)) return 'bad';
  const slot = Math.floor(ts / CODE_WINDOW_MS);
  /* ==5.66== extraOk：从 ts 那个窗口往回再认几个窗口。
     默认 1（=当前窗 + 上一个窗，最多 60 秒）；断网补传那条路要给到 20（≈10 分钟）。
     ⚠️ 判码的时间点必须是**学生取到码那一刻**（at），不是请求到达的 now ——
     学生扫完码要先跑定位（最多 12 秒）、再走一趟跨境请求（1~2 秒），
     高峰 30 人同时打卡时服务端排队还可能排十几秒；按 now 算就会出现
     「人明明对着屏幕扫的码，系统说过期了」——2026-11-25 下午大量学生打不上就是这个。
     at 在下面已经被夹到 [now-90s, now+2min]，放宽不会变成「拿昨天的码来补卡」。 */
  for (let k = 0; k <= extraOk; k++) if ((await codeAt(sec, slot - k)) === want) return 'ok';
  for (let k = extraOk + 1; k <= extraOk + 4; k++) if ((await codeAt(sec, slot - k)) === want) return 'stale';
  return 'bad';
}

/** 打卡产生的考勤要不要写进量化：与前端 Quant.syncAtt **一字不差**（按当天最重的一次 + 迟到按分钟），幂等
 *
 *  ==10.25== 2026-12-08 主理人报「05 班班分不对，12/07 迟到扣了两遍」：
 *   · 旧版这里固定 `delta = rules['att:迟到'].delta`（-2），把细则「2 分/分钟、满 10 分钟一律 20 分」丢了；
 *     而前端写的是「考勤·迟到 N 分钟」+ 按分钟的分值 → **两边名目和分值都不同**，
 *     合并后谁也没盖掉谁，同一天同一人躺着两条 → 班分多扣。
 *   · 旧版用 `filter` 物理抹掉旧记录 —— 抹了等于没抹：客户端本地还留着那份，
 *     下次 push 又原样推回来。现在改成**打墓碑**（`_d` + `_u`），才能真正传播出去。
 */
function syncAttQuant(data, clsId, date) {
  if (!clsId || !date) return;
  const RANK = { '正常': 0, '病假': 1, '迟到': 2, '早退': 2, '事假': 3 };
  /* 与前端 Att.latePoints 同口径 */
  const LATE_PER_MIN = 2, LATE_CAP_MIN = 10, LATE_FLAT = 20;
  const latePts = m => { const v = Math.max(1, Math.round(+m || 0)); return v <= LATE_CAP_MIN ? -(LATE_PER_MIN * v) : -LATE_FLAT; };
  const now = Date.now();
  const list = Array.isArray(data.quant_log) ? data.quant_log : [];
  const rules = Array.isArray(data.quant_rules) ? data.quant_rules : [];

  /* ① 每人取最重的那一次；迟到还要取「最重那次」里分钟最多的 */
  const worst = {};
  (Array.isArray(data['att:' + date]) ? data['att:' + date] : []).forEach(r => {
    if (!r || !r.studentId) return;
    const cur = worst[r.studentId];
    if (!cur) { worst[r.studentId] = { status: r.status, lateMin: r.lateMin || 0 }; return; }
    const nr = RANK[r.status] || 0, cr = RANK[cur.status] || 0;
    if (nr > cr || (nr === cr && (r.lateMin || 0) > (cur.lateMin || 0)))
      worst[r.studentId] = { status: r.status, lateMin: r.lateMin || 0 };
  });

  /* ② 算出这一天这个班「应该有哪些记录」—— 名目与分值和前端完全对齐 */
  const want = {};
  (Array.isArray(data.students) ? data.students : []).forEach(s => {
    if (!s || s.classId !== clsId) return;
    const w = worst[s.id];
    if (!w || !w.status || w.status === '正常') return;
    if (w.status === '迟到'){
      const min = Math.max(1, Math.round(+(w.lateMin || 1)));
      const pts = latePts(min);
      if (!pts) return;
      want[s.id] = { label: '考勤·迟到 ' + min + ' 分钟', delta: pts, lateMin: min };
      return;
    }
    const r = rules.find(x => x.key === 'att:' + w.status);
    if (!r || !r.delta) return;
    want[s.id] = { label: r.label || w.status, delta: r.delta, lateMin: 0 };
  });

  /* ③ 该留的留、该改的改、该删的打墓碑（绝不物理抹） */
  const head = 'q' + clsId + date;
  list.forEach(x => {
    if (!x || x._d || x._src !== 'att' || x.clsId !== clsId || x.date !== date) return;
    const id = String(x.id || '');
    const sid = id.indexOf(head) === 0 ? id.slice(head.length) : String(x.studentId || '');
    const w = sid ? want[sid] : null;
    if (w && id === head + sid){
      if (x.label !== w.label || Number(x.delta) !== Number(w.delta) || x.studentId !== sid || Number(x.lateMin || 0) !== Number(w.lateMin || 0)){
        x.label = w.label; x.delta = w.delta; x.studentId = sid; x.lateMin = w.lateMin; x._u = now;
      }
      return;
    }
    x._d = true; x._u = now;                       // 旧随机 id 残留 / 状态改回正常 / 不该记的
  });
  /* ④ 补上还没有的（含把墓碑复活） */
  Object.keys(want).forEach(sid => {
    const w = want[sid], id = head + sid;
    const old = list.find(x => x && x.id === id);
    if (old){
      if (old._d){ old._d = false; old._u = now; }
      old.clsId = clsId; old.date = date; old.studentId = sid;
      old.label = w.label; old.delta = w.delta; old.lateMin = w.lateMin; old._src = 'att';
      if (!old._u) old._u = now;
      return;
    }
    list.push({ id, clsId, date, studentId: sid, label: w.label, delta: w.delta, lateMin: w.lateMin, _src: 'att', _u: now });
  });
  data.quant_log = list;
}

/* ==5.28== 待核结算规矩（主理人 2026-11-11 拍板，写进系统）：
   ① 定位取不到 / 偏差超限 → 记「待核」，不算缺卡（v51 起的老口径，这里成文）；
   ② 待核 24 小时内可在学生端（位置密钥重打，见 doSign 的 KEYLATE 拦）或教务端核销；
   ③ 跨日仍未核销（超过 24 小时）→ 结算计「缺卡」。
   KV 没有定时器，结算靠「谁来读谁结」：pull（次日首次读取该日考勤）时顺手落账 ——
   只动 sign:{date} 里 status 仍是「待核」的记录：status 改「缺卡」、盖 settledAt，
   并补一条 att:{date}（请假优先：已有病假/事假的不覆盖），量化照 syncAttQuant 走。
   ⚠️ 只有真结算了才写回 org/data —— 平常一次 pull 不多出一次写。 */
function settlePendingSigns(data, now) {
  const today = cnParts(now).date;
  let changed = false;
  for (const [k, arr] of Object.entries(data)) {
    if (k.indexOf('sign:') !== 0 || !Array.isArray(arr)) continue;
    const date = k.slice(5);
    if (date >= today) continue;                      // 今天与未来的不动
    const students = Array.isArray(data.students) ? data.students : [];
    const slots = Array.isArray(data.att_slots) ? data.att_slots : [];
    const rules = data.sign_rules || {};
    for (const rec of arr) {
      if (!rec) continue;
      /* ==5.63== 待核可能躺在两处：顶层（最近一次）或 slots.<时段>（更早的那次）。
         两处都得结算 —— 否则「上午待核、下午正常打了」的那条上午待核永远没人管。 */
      const pend = [];
      if (rec.status === '待核')
        pend.push({ obj: rec, pid: effSign(rules, slots, cnParts(Number(rec.at) || now).min).pid, top: true });
      if (rec.slots && typeof rec.slots === 'object')
        for (const [spid, e] of Object.entries(rec.slots))
          if (e && e.status === '待核' && !pend.some(x => x.pid === spid))
            pend.push({ obj: e, pid: spid, top: false });
      for (const it of pend) {
        if (now - (Number(it.obj.at) || 0) <= 24 * 3600 * 1000) continue;   // 24 小时核销窗未关
        it.obj.status = '缺卡';
        it.obj.settledAt = now;
        it.obj.settleNote = '待核跨日未核销（超 24 小时），自动结算为缺卡';
        if (it.top) { rec.settledAt = now; rec.settleNote = it.obj.settleNote; }
        changed = true;
        const stu = students.find(x => x && x.id === rec.studentId);
        const clsId = stu ? stu.classId : '';
        /* ==5.59== 结算到「那天打卡那一刻」所属的时段，不再看今天教务选的是上午还是下午 */
        const pid = it.pid;
        const akey = 'att:' + date;
        const aarr = Array.isArray(data[akey]) ? data[akey] : [];
        const old = aarr.find(x => x && x.studentId === rec.studentId && (x.pid || 'am') === pid);
        if (old && (old.status === '病假' || old.status === '事假')) continue;   // 假是教务批的，不覆盖
        data[akey] = aarr.filter(x => !(x && x.studentId === rec.studentId && (x.pid || 'am') === pid))
                         .concat([{ id: old ? old.id : 'a' + rec.studentId + date + pid,
                                    studentId: rec.studentId, status: '缺卡', pid, _u: now }]);
        syncAttQuant(data, clsId, date);
      }
    }
  }
  return changed;
}

/* ==5.28== 打卡并发写保护（压测发现：30 个学生同时打卡会互相冲掉记录）。
   doSign 是「读 org/data → 改 → 写回」，中间隔着 secret()/codeCheck() 的 await ——
   两个请求一交错，后写回的那个就会把先写回的整份覆盖掉（丢写）。
   两道保险：
   ① 本隔离体互斥：同一进程里的打卡请求排队串行 —— dev / 同隔离体并发直接根治；
   ② 写后核对：写完立刻回读，自己那条不在就说明被另一个隔离体的并发写冲了 ——
      把「我这一条」重新叠到最新数据上（最多 5 次），跨隔离体并发也不丢。 */
const SIGN_WRITE_QUEUE = new Map();
function withDataLock(key, fn) {
  const run = (SIGN_WRITE_QUEUE.get(key) || Promise.resolve()).catch(() => {}).then(fn);
  SIGN_WRITE_QUEUE.set(key, run);
  return run.finally(() => { if (SIGN_WRITE_QUEUE.get(key) === run) SIGN_WRITE_QUEUE.delete(key); });
}

async function doSign(s, me, body) {
  if (me.role !== STUDENT || !me.studentId) return json({ error: '这个账号不是学生，打不了卡' }, 403);
  return withDataLock('org/data', () => doSignInner(s, me, body));
}

async function doSignInner(s, me, body) {
  const data = (await s.get('org/data', { type: 'json' })) || {};
  const rules = data.sign_rules || null;
  const sid = me.studentId;
  const now = Date.now();
  const sec = await secret(s);

  /* 打卡时刻：联网就是服务器现在；
     断网补传时带的是学生按下打卡的那一刻（本机时钟已用 serverNow 校过），
     **就用它判定迟到** —— 断网不该让人白打，改手机时间也没用（钟是校过的，
     而且报未来的时间会被下面那行拉回现在）。 */
  let at = Number(body.at);
  if (!Number.isFinite(at) || at <= 0) at = now;
  if (at > now + 120000) at = now;
  const offline = !!body.offline && at < now - 20000;
  /* v51：客户端现在会带「**取到码那一刻**」上来（先码后定位：定位跑完才提交，
     定位慢几秒不会把准时拖成迟到了）。码的有效期就是两个 30 秒窗口，
     所以联网这条路最多允许往回 90 秒；再早的就不认了 ——
     别让改过的客户端拿一个很旧的时刻来报到。（断网那条路照旧不限，见上。） */
  if (!offline && at < now - 90000) at = now;
  const p = cnParts(at);
  const date = String(body.date || p.date);

  /* ── 位置密钥（教务手里的 4 位码）──
     学生人就在教室、只是手机定位飘（取不到位置，或坐标压不到半径内）的时候，
     找教务要一枚当天的位置密钥，输进来当场算「正常 / 迟到」，不留待核。
     密钥放在机构共享区的 sign_keys 里：教务端读得到（要显示进度条），
     学生端的读白名单里没有这个键 —— 学生们根本拿不到，只能从教务手里要。
     名额按「当天用这枚密钥打上的人数」算，不用另存计数，省掉并发写冲突。

     ⚠️ v51 起定位**不再是拦路虎**（见下面 way 那段）：定位不过照样打得上，
        只是记待核。密钥的意义从「唯一的补救」变成「当场就把它改对」。 */
  const keys = Array.isArray(data.sign_keys) ? data.sign_keys : [];
  let keyHit = null, keyTarget = null;
  if (body.key != null && String(body.key).trim() !== '') {
    const stu = (Array.isArray(data.students) ? data.students : []).find(x => x && x.id === sid);
    const stuCls = stu ? stu.classId : '';
    keyHit = keys.find(x => x && !x._d
      && String(x.code) === String(body.key).trim()
      && x.date === date
      && (!x.clsId || x.clsId === stuCls)) || null;
    if (!keyHit) return json({ error: '这个位置密钥不对，或者已经不是今天那一枚了 —— 找教务老师要今天的', code: 'BADKEY' }, 400);
    const used = (Array.isArray(data['sign:' + date]) ? data['sign:' + date] : [])
      .filter(x => x && x.keyId === keyHit.id);
    const limit = Number(keyHit.limit) || 5;
    if (!used.some(x => x && x.studentId === sid) && used.length >= limit)
      return json({ error: '这枚位置密钥的 ' + limit + ' 个名额已经用完了，找教务老师再要一枚', code: 'KEYFULL' }, 400);
    /* ==5.28== 待核核销窗（主理人 2026-11-11 拍板）：待核记录 24 小时内可用位置密钥
       核销（学生端重打当场改对）。超窗的要么已被惰性结算成「缺卡」、要么马上会被 ——
       再输密钥也不放行，请找教务老师处理。
       核销目标认「今天 + 昨天」里这条学生最新的「待核」：
       昨天半夜打的卡今天早上核销，重打落的是今天的键 —— 老记录由下面的核销分支补改。 */
    /* keyTarget 在外层函数作用域声明（跨日核销回写要用） */
    for (const d of [date, cnParts(now - 86400000).date]) {
      const rec = (Array.isArray(data['sign:' + d]) ? data['sign:' + d] : []).find(x => x && x.id === sid);
      if (rec && rec.status === '待核') {
        if (now - (Number(rec.at) || 0) > 24 * 3600 * 1000)
          return json({ error: '那条待核已经超过 24 小时，不能再核销了 —— 请找教务老师处理', code: 'KEYLATE' }, 400);
        keyTarget = d;
        break;
      }
    }
  }

  /* ── v51：先码、后定位 ──
     学生那边先把码（当场扫 / 当场抄，二选一）拿到手，**取到码那一瞬间就是打卡时刻**，
     定位在码之后跑。所以定位这一关从「拦路虎」降级成「证据」：
       · 取不到位置        → way='geo-none'，照样打上，记待核
       · 坐标压不进半径内  → way='geo-far' ，照样打上，记待核
       · 在半径内          → 不额外标（way 仍是 'code'，距离记在 dist 里给教务看）
     这样学生不会因为「定位慢了几秒」把准时拖成迟到 —— 那正是这次改顺序的由头。
     人确实在教室、只是手机定位飘的，找教务要一枚位置密钥，输进来当场算正常。 */
  let way = 'self', dist = null, geoNone = false, geoFar = false;
  if (body.code != null && String(body.code) !== '') {
    /* 判码按「取到码那一刻」at 算，不按请求到达的 now（见 codeCheck 注释）。
       断网补传：at 可能是几十分钟前，放宽到 20 个窗口（≈10 分钟）——
       以前这里按 now 判，补传必然是「过期」，队列永远清不掉（学生以为自己打上了，其实没有）。 */
    const codeVerdict = await codeCheck(sec, body.code, at, offline ? 20 : 1);
    if (codeVerdict === 'stale')
      return json({ error: '那个码过期了 —— 看一眼现在屏幕上的 6 位数字再输一次', code: 'EXPIRED' }, 400);
    if (codeVerdict !== 'ok')
      return json({ error: '码不对 —— 请核对屏幕上的数字再试一次', code: 'BADCODE' }, 400);
    way = 'code';
  }
  const hasGeo = body.lat != null && body.lng != null;
  /* 教务配过校区坐标才判位置 —— 没配就没有这道关，谁在哪儿都说得过去 */
  if (rules && rules.lat != null) {
    if (!hasGeo) geoNone = true;
    else {
      dist = Math.round(distM(rules.lat, rules.lng, Number(body.lat), Number(body.lng)));
      if (dist > Number(rules.radius || 150)) geoFar = true;
    }
  }
  if (keyHit) way = 'key';                       /* 密钥放行：不再因为定位判待核 */
  else if (geoNone) way = 'geo-none';
  else if (geoFar) way = 'geo-far';
  else if (hasGeo && rules && rules.lat != null && way === 'self') way = 'geo';

  /* 迟到：一律按打卡那一刻算，跟学生手机现在几点无关 */
  /* ==5.59== 该按哪个时段的上课时间判：effSign 用「打卡那一刻的钟点」挑时段，
     上午看 07:50、下午看 14:50，自定义时间才用 customStart ——
     教务中午没去切换，下午的卡也不会再被当成迟到一个小时。 */
  const eff = effSign(rules, data.att_slots, p.min);
  let status = '正常', lateMin = 0;
  if (rules && eff.startAt) {
    const start = hm2min(eff.startAt);
    /* 零宽限：lateAfter 默认 0 —— 到点就迟到，过一分钟都算 */
    const late = Number(rules.lateAfter === undefined ? 0 : rules.lateAfter);
    const before = Number(rules.windowBefore === undefined ? 60 : rules.windowBefore);
    const after = Number(rules.windowAfter === undefined ? 30 : rules.windowAfter);
    if (start !== null) {
      if (p.min > start - before || p.min < start - before - 720) { /* 正常区间内，或跨天 */ }
      lateMin = Math.max(0, p.min - start);
      status = lateMin > late ? '迟到' : '正常';
      if (p.min > start + after) status = '待核';   // 下课都半小时了才来，交教务核对
      if (p.min < start - before) status = '待核';   // 太早打也说不通，同样交教务
    }
  } else {
    status = '待核';   // 教务还没配打卡设置，先记下来，别让学生白打
  }
  /* 定位这关没过（取不到位置 / 人不在半径内）：**打卡成立**，只是没定性，
     交教务核对 —— 教务端「改为准时到」一下就好。
     ⚠️ lateMin 已经被上面算出来了，这里**故意留着**：
        哪怕判待核，也让教务看见「按码算其实迟了 3 分钟」，好判断要不要放行。 */
  if (way === 'geo-none' || way === 'geo-far') status = '待核';
  if (way === 'self') status = '待核';

  /* 一天一人一条：重复打卡是覆盖，不会堆成一片，但每次尝试都留痕。
     ==5.63== 一天有上午/下午两个时段，这条规矩**只对同一个时段成立**：
     以前顶层字段就是全部，下午再打一次会把上午那次整个顶掉 ——
     学生端那边又只看「今天有没有记录」，上午打完下午就再也不给打。
     现在每个时段那次事实另存进 slots（键=时段 id），顶层字段仍是「最近一次」，
     老读者（教务端、看板、结算）一字不用改。 */
  const key = 'sign:' + date;
  const arr = Array.isArray(data[key]) ? data[key] : [];
  const prev = arr.find(x => x && x.id === sid);
  const pidOfSign = eff.pid;
  const slotsPrev = Object.assign({}, (prev && prev.slots && typeof prev.slots === 'object') ? prev.slots : {});
  /* 老数据只有顶层、没有 slots：按「上一次打卡那一刻」把它补进对应时段，别让它凭空消失 */
  if (prev && prev.at && !slotsPrev[pidOfSign]) {
    const prevPid = effSign(rules, data.att_slots, cnParts(Number(prev.at) || now).min).pid;
    if (!slotsPrev[prevPid])
      slotsPrev[prevPid] = { at: prev.at, way: prev.way, status: prev.status, lateMin: prev.lateMin };
  }
  const rec = {
    id: sid, studentId: sid, userId: me.id,
    at, date, way, status, lateMin,
    keyId: keyHit ? keyHit.id : undefined,      /* 用了哪枚位置密钥放行（教务可回查） */
    dist: dist === null ? undefined : dist,
    acc: body.acc == null ? undefined : Number(body.acc),
    dev: String(body.dev || '').slice(0, 40),
    by: 'self',
    /* 断网打卡：记下「什么时候按的」和「什么时候传上来的」，教务一眼能看出差别 */
    recvAt: now,
    /* ==5.65== 这条 _u 必须有：教务端本地也存着同一个学生的同一 id 记录（上午那条），
       pull 合并是「_u 大的赢」，服务端这条没有 _u 就算 0 → 合并不进去，
       同一天**第二次（下午）打卡**永远进不到教务端，卡片一直显示「未打卡」，
       只能教务手动签（2026-11-25 下午主理人报的 bug）。
       前端 mergeList 现在也认 recvAt 兜底，但新记录一律带上 _u，别让兜底当主力。 */
    _u: now,
    offline: offline || undefined,
    slots: Object.assign(slotsPrev, {
      [pidOfSign]: { at, way, status, lateMin, pid: pidOfSign,
                     dist: dist === null ? undefined : dist,
                     keyId: keyHit ? keyHit.id : undefined, by: 'self' },
    }),
    attempts: (prev && Array.isArray(prev.attempts) ? prev.attempts : []).concat(
      [{ at, way, dist, status }]).slice(-5),
  };
  data[key] = arr.filter(x => x && x.id !== sid).concat([rec]);

  /* 只有「正常 / 迟到」才写进考勤 —— 考勤是量化的源头，
     「待核」还没定性，不能先替教务扣了分 */
  let wrote = null, wroteCls = null, wrotePid = null;
  if (status === '正常' || status === '迟到') {
    const stu = (Array.isArray(data.students) ? data.students : []).find(x => x && x.id === sid);
    const clsId = stu ? stu.classId : '';
    const slots = Array.isArray(data.att_slots) ? data.att_slots : [];
    const pid = effSign(rules, data.att_slots, p.min).pid;
    const akey = 'att:' + date;
    const aarr = Array.isArray(data[akey]) ? data[akey] : [];
    const old = aarr.find(x => x && x.studentId === sid && (x.pid || 'am') === pid);
    /* 请过假的那天不以打卡覆盖 —— 假是教务批的，优先级高于打卡 */
    if (old && (old.status === '病假' || old.status === '事假')) {
      wrote = 'leave';
    } else {
      data[akey] = aarr.filter(x => !(x && x.studentId === sid && (x.pid || 'am') === pid))
                       .concat([{ id: old ? old.id : 'a' + sid + date + pid, studentId: sid, status, pid, lateMin, _u: now }]);
      if (clsId) syncAttQuant(data, clsId, date);
      wrote = 'att';
      wroteCls = clsId; wrotePid = pid;
    }
  }

  /* ==5.28== 跨日核销：密钥重打落的是今天，但核销目标在昨天 ——
     老记录一并改对（status/way/keyId + redeemedAt 留痕给教务回查），
     那一天的考勤与量化跟着补（请假优先，病假/事假不覆盖）。 */
  let redeemed = null;
  if (keyHit && keyTarget && keyTarget !== date && (status === '正常' || status === '迟到')) {
    const oldArr = Array.isArray(data['sign:' + keyTarget]) ? data['sign:' + keyTarget] : [];
    const oldRec = oldArr.find(x => x && x.id === sid);
    if (oldRec) {
      oldRec.status = status; oldRec.way = 'key'; oldRec.keyId = keyHit.id;
      oldRec.redeemedAt = now;
      oldRec.redeemNote = '位置密钥核销（24 小时窗内）';
      oldRec._u = now;              /* ==5.65== 同上：改了就要换 _u，否则教务端合并不进来 */
      data['sign:' + keyTarget] = oldArr;
      redeemed = keyTarget;
      const stu2 = (Array.isArray(data.students) ? data.students : []).find(x => x && x.id === sid);
      const clsId2 = stu2 ? stu2.classId : '';
      const slots2 = Array.isArray(data.att_slots) ? data.att_slots : [];
      /* ==5.59== 核销回写按「那条待核本来打卡的钟点」定时段（昨天上午的卡就回上午） */
      const pid2 = effSign(rules, slots2, cnParts(Number(oldRec.at) || now).min).pid;
      const akey2 = 'att:' + keyTarget;
      const aarr2 = Array.isArray(data[akey2]) ? data[akey2] : [];
      const old2 = aarr2.find(x => x && x.studentId === sid && (x.pid || 'am') === pid2);
      if (!(old2 && (old2.status === '病假' || old2.status === '事假'))) {
        data[akey2] = aarr2.filter(x => !(x && x.studentId === sid && (x.pid || 'am') === pid2))
                         .concat([{ id: old2 ? old2.id : 'a' + sid + keyTarget + pid2,
                                    studentId: sid, status, pid: pid2, lateMin, _u: now }]);
        syncAttQuant(data, clsId2, keyTarget);
      }
    }
  }

  await s.setJSON('org/data', data);
  /* ==9.20== 打卡也必须升版本戳。v180 只补了变量名叫 `d` 的那 8 处，
     doSign 这里用的是 `data`，漏了 —— 后果是：学生打完卡，服务端确实存进去了，
     但教务端/看板 pull 时版本没变，服务端回「没变化」不返数据，
     于是**主理人那边一直显示没打**（2026-12-01 早高峰现场，学生说打了、老师看不到）。 */
  await bumpVer(s);

  /* ==5.28== ② 写后核对（跨隔离体保险）：rec.recvAt === now 是本请求的指纹。
     回读后自己那条不在 = 被另一个隔离体的并发写冲掉 —— 把打卡记录、
     考勤（请假优先的口径照旧）与量化重新叠到最新数据上，最多重试 5 次。 */
  let verified = false;
  for (let i = 0; i < 5 && !verified; i++) {
    const back = (await s.get('org/data', { type: 'json' })) || {};
    const arr2 = Array.isArray(back['sign:' + date]) ? back['sign:' + date] : [];
    verified = arr2.some(x => x && x.id === sid && x.recvAt === now);
    if (verified) break;
    back['sign:' + date] = arr2.filter(x => x && x.id !== sid).concat([rec]);
    if (wrote === 'att') {
      const akey2 = 'att:' + date;
      const aarr2 = Array.isArray(back[akey2]) ? back[akey2] : [];
      const old2 = aarr2.find(x => x && x.studentId === sid && (x.pid || 'am') === wrotePid);
      if (!(old2 && (old2.status === '病假' || old2.status === '事假'))) {
        back[akey2] = aarr2.filter(x => !(x && x.studentId === sid && (x.pid || 'am') === wrotePid))
                         .concat([{ id: old2 ? old2.id : 'a' + sid + date + wrotePid, studentId: sid, status, pid: wrotePid, lateMin, _u: now }]);
        syncAttQuant(back, wroteCls, date);
      }
    }
    await s.setJSON('org/data', back);
    await bumpVer(s);
  }

  /* ==5.66== 把刚写好的那条 sign 记录一起回给客户端：
     学生会当场看到「已打卡」，不用等下一轮 pull（以前要等最多 15 秒，
     等不到就以为没打上、再去打一次 —— 主理人反馈的「打上了还显示未打卡」）。
     客户端拿到用 Store.mergeRemote 静默并进本地（不触发 push，省流量）。 */
  return json({ ok: true, serverNow: now, date, status, lateMin, dist, way, wrote, at,
                rec, offline: !!offline, redeemed: redeemed || undefined,
                retried: verified ? undefined : true });
}

/* ══ 考试抽签 ══
   80 人同时点「抽签」如果让服务端逐个随机分配，Blob 没有事务会撞号。
   所以服务端只负责「教务按一下开抽 → 存一个随机种子」，
   序号由各端用同一个确定性算法本地算（先排序再按种子洗牌），
   所有人算出的名单完全一致，且零并发冲突。 */
async function doDraw(s, me, body) {
  if (!me.isStaff) return json({ error: '抽签由教务开' }, 403);
  const data = (await s.get('org/data', { type: 'json' })) || {};
  const name = String(body.name || '').trim();
  if (!name) return json({ error: '给这次抽签起个名字' }, 400);
  const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : [];
  if (!ids.length) return json({ error: '没有要抽签的学员' }, 400);
  const arr = Array.isArray(data.exam_draws) ? data.exam_draws : [];
  const old = arr.find(x => x && x.name === name);
  const item = {
    id: old ? old.id : 'd' + Date.now().toString(36),
    name, seed: randHex(8), ids,
    round: (old ? (old.round || 1) : 0) + 1,
    at: Date.now(), by: me.name || me.user,
  };
  data.exam_draws = arr.filter(x => !(x && x.name === name)).concat([item]);
  await s.setJSON('org/data', data);
  await bumpVer(s);
  return json({ ok: true, draw: item });
}

/* ══ 数据备份 / 恢复（==5.28==，仅首位教务）══
   主理人拍板的上线前整改五件套之最优先项：换设备 / 数据出事时能整库导出、整库还原。
   键位一览（与全库其余读写同一套命名）：
     org/data          机构共享区（名册、考勤、作业、量化、打卡、课表、通知……全在这一个键里）
     org/owner         首位教务身份卡
     sys/secret        令牌签名密钥（跟着备份走：恢复后老令牌仍然有效）
     sys/users         账号索引（uid 列表）
     sys/bddev         看板设备登记
     auth/{uid}        每个账号的凭据与角色
     data/{uid}        每个人的私有区
     devmap/{uid}      学生设备绑定
     rate/{uid}        登录限流计数
   devacct/{设备} 没法枚举（键里是设备指纹）—— 不进备份；丢了只是学生要重绑一次设备，自愈。 */
const BACKUP_VERSION = 1;
const BACKUP_STATIC_KEYS = ['org/owner', 'org/data', 'sys/secret', 'sys/users', 'sys/bddev'];
const BACKUP_PER_UID_PREFIX = ['auth/', 'data/', 'devmap/', 'rate/'];

async function doBackupDump(s, me) {
  if (me.role !== SUPER) return json({ error: '只有首位教务能导出备份' }, 403);
  const idx = await uidIndex(s);
  const keys = [...BACKUP_STATIC_KEYS];
  for (const uid of idx.ids)
    for (const p of BACKUP_PER_UID_PREFIX) keys.push(p + uid);
  const out = [];
  let bytes = 0;
  for (const k of keys) {
    const v = await s.get(k, { type: 'json' });
    if (v === undefined || v === null) continue;
    bytes += JSON.stringify(v).length + k.length;
    out.push({ key: k, value: v });
  }
  return json({
    ok: true, kind: 'liyun-backup', version: BACKUP_VERSION,
    exportedAt: Date.now(), count: out.length, bytes, keys: out,
  });
}

async function doBackupRestore(s, me, body) {
  if (me.role !== SUPER) return json({ error: '只有首位教务能恢复备份' }, 403);
  const b = body.backup;
  if (!b || b.kind !== 'liyun-backup' || !Array.isArray(b.keys))
    return json({ error: '这不是砺蕴导出的备份文件（格式不对）' }, 400);
  if (Number(b.version) > BACKUP_VERSION)
    return json({ error: `备份文件版本比当前系统新（${b.version} > ${BACKUP_VERSION}），请先升级系统再恢复` }, 400);
  if (JSON.stringify(b).length > 900 * 1024)
    return json({ error: '备份文件太大了（超过 900KB），边缘函数收不下 —— 联系开发者处理' }, 413);

  /* 恢复点先行：把恢复范围内现有的值全部快照进 backup:restorePoint。
     KV 没有事务 —— 万一恢复写到一半烂尾，首位教务可以从这份快照兜底回来。
     快照里没值的键记 null，恢复回来时跳过即可（等于没这个键）。 */
  const scope = b.keys.map(x => x && x.key).filter(Boolean);
  const snap = [];
  for (const k of scope) {
    if (k === 'backup:restorePoint') continue;
    const v = await s.get(k, { type: 'json' });
    snap.push({ key: k, value: v === undefined ? null : v });
  }
  await s.setJSON('backup:restorePoint', {
    savedAt: Date.now(),
    from: { version: b.version, exportedAt: b.exportedAt || null, count: b.count || null },
    keys: snap,
  });

  let restored = 0, skipped = 0;
  for (const it of b.keys) {
    if (!it || !it.key || it.key === 'backup:restorePoint' || it.value === undefined || it.value === null) { skipped++; continue; }
    await s.setJSON(it.key, it.value);
    restored++;
  }
  return json({
    ok: true, restored, skipped, total: scope.length,
    restorePoint: true, exportedAt: b.exportedAt || null,
  });
}

/* ── 账号管理 ──
   看列表：任何教务都行（排课时要选「上课老师」，得知道有哪些老师）。
   建号 / 改带班 / 重置密码 / 停用 / 删除：首位教务 + 总教务。
   ⚠️ 总教务（office）=「办公室那台工作手机」上用的号（用户 2026-10-02 定），
      权限与首位教务基本齐平，但唯独动不了首位教务那个账号（见下面的 target.role 拦）。
   演示 / 看板账号仍然只有首位教务看得见（下面的 isDemoAcct 判断没动）。 */
async function doUsers(s, me, body) {
  /* ==5.27== 授课老师全功能只读：账号列表可以看（发账号 / 排课选老师都要用，
     返回的字段本就不含密码）；list 之外的改动仍走下面的 canManage 拦 */
  if (!me.isStaff && !(me.role === TEACHER && (String(body.op || 'list') === 'list' || String(body.op || 'list') === 'list-light')))
    return json({ error: '只有教务可以管理账号' }, 403);
  const op = String(body.op || 'list');
  const canManage = me.role === SUPER || me.role === OFFICE;
  if (op !== 'list' && op !== 'list-light' && !canManage) return json({ error: '账号只有首位教务和总教务能改' }, 403);
  const idx = await uidIndex(s);

  /* ==5.51== 轻量列表：一次 get 就够（见 lightOf 的说明）。
     与 list 的差别只有「不逐条读 auth」，返回字段对前端是超集。 */
  if (op === 'list-light') {
    let recs = idx.recs || {};
    if (Object.keys(recs).length !== idx.ids.length) {
      recs = {};
      for (const uid of idx.ids) {
        const a = await s.get(`auth/${uid}`, { type: 'json' });
        if (a) recs[uid] = lightOf(a, uid);
      }
      idx.recs = recs;
      await s.setJSON('sys/users', idx);
    }
    const out = [];
    for (const uid of idx.ids) {
      const r = recs[uid];
      if (!r) continue;
      if (isDemoAcct(r) && me.role !== SUPER) continue;
      out.push(r);
    }
    return json({ ok: true, users: out, ownerId: me.id, light: true });
  }

  if (op === 'list') {
    const out = [];
    for (const uid of idx.ids) {
      const a = await s.get(`auth/${uid}`, { type: 'json' });
      if (!a) continue;
      /* 演示 / 看板账号只有首位教务看得见 —— 别的教务排课选「授课老师」也不该选到它们 */
      if (isDemoAcct(a) && me.role !== SUPER) continue;
      out.push({
        id: uid, user: a.user || '', name: a.name || a.user || '',
        role: a.role || TEACHER, classIds: a.classIds || [],
        studentId: a.studentId || '',
        active: a.active !== false, createdAt: a.createdAt || 0,
        /* ==5.38== 系统保护标记（巡检探针号）：学生账号页据此亮徽章、藏按钮 */
        sysProtected: a.sysProtected === true,
      });
    }
    return json({ ok: true, users: out, ownerId: me.id });
  }

  const normUser = canonUser(body.user);
  const cls = Array.isArray(body.classIds) ? body.classIds.filter(Boolean) : [];

  /* 建一个号。学生号额外挂 studentId —— 学生端「只看自己的」全靠这个字段。
     extra 里带 demo / board 标记：演示四个号和看板专用号都靠它认（老账号认名字前缀）。 */
  const mkUser = async (u, pass, role, name, extra) => {
    const nu = canonUser(u);
    const bad = userErr(nu);
    if (bad) return { err: bad };
    /* 「总教务」不走 normRole —— 它不在 ASSIGNABLE 里（改身份改不出来），
       只能从这一条 create 路进来，而且**全系统只准有一个**：
       已经有一个在册了就拒掉（停用/已删的不算，那种是腾位置给新的）。 */
    const wantOffice = String(role) === OFFICE;
    /* ==5.37== 学生 6 位起（方案A：by+4 位数字），教职仍 8 位 */
    const roleFinal = wantOffice ? OFFICE : normRole(role);
    const min = roleFinal === STUDENT ? STUDENT_MIN_PASS : MIN_PASS;
    if (String(pass || '').length < min) return { err: `密码至少 ${min} 位` };
    if (wantOffice) {
      for (const u2 of idx.ids) {
        const a2 = await s.get(`auth/${u2}`, { type: 'json' });
        if (a2 && a2.role === OFFICE && a2.active !== false) return { err: '总教务只能有一个' };
      }
    }
    const uid = await hex('u|' + nu);
    if (await s.get(`auth/${uid}`, { type: 'json' })) return { err: '这个用户名已经存在' };
    const salt = randHex(16);
    const ex = extra || {};
    const rec = {
      salt, hash: await hex(pass + '|' + salt), role: wantOffice ? OFFICE : normRole(role),
      name: String(name || nu).trim().slice(0, 24) || nu,
      classIds: cls, active: true, user: nu, createdAt: Date.now(), createdBy: me.id,
    };
    if (ex.studentId) rec.studentId = String(ex.studentId);
    if (ex.demo === true)  rec.demo  = true;
    if (ex.board === true) rec.board = true;
    await s.setJSON(`auth/${uid}`, rec);
    if (!idx.ids.includes(uid)) idx.ids.push(uid);
    idxPut(idx, rec, uid);   // ==5.51== 摘要随建号同步
    await s.setJSON('sys/users', idx);
    return { id: uid, user: nu };
  };

  if (op === 'create') {
    const r = await mkUser(body.user, body.pass, body.role, body.name,
                           { studentId: body.role === STUDENT ? body.studentId : '',
                             demo: body.demo, board: body.board });
    if (r.err) return json({ error: r.err }, 400);
    return json({ ok: true, id: r.id });
  }

  /* 批量建号：名册页「一键为学生建账号」，80 个号一次建完。
     单个失败不影响其余的 —— 撞名的那几个单独报回来，教务改一下名字再点。 */
  if (op === 'createMany') {
    const list = Array.isArray(body.list) ? body.list : [];
    if (!list.length) return json({ error: '没有要建的账号' }, 400);
    if (list.length > 300) return json({ error: '一次最多建 300 个' }, 400);
    const ok = [], fail = [];
    for (const it of list) {
      const r = await mkUser(it.user, it.pass, it.role || STUDENT, it.name,
                             { studentId: it.studentId, demo: it.demo, board: it.board });
      if (r.err) fail.push({ user: String(it.user || ''), err: r.err });
      else ok.push(r);
    }
    return json({ ok: true, n: ok.length, fail });
  }

  /* ==5.47== 老号补挂档案（批量建号幂等的配套动作）：名册删档重导之后，老账号还在、
     studentId 却指向已经删掉的学员档案 —— 学员登录后看不到自己的考勤/作业，
     教务那边又看着「这个学员没号」反复去建（开学日 kq06-01…20 撞名事故的根）。
     这里只做一件事：把学生号的 studentId 换成新档案（新档案还在才收），
     密码 / 名字 / 角色 / 班别一概不动。调用方客户端已按「同名 + 老档案已删」筛过。 */
  if (op === 'relink') {
    const list = Array.isArray(body.list) ? body.list : [];
    if (!list.length) return json({ error: '没有要补挂的账号' }, 400);
    if (list.length > 300) return json({ error: '一次最多补挂 300 个' }, 400);
    const shared = (await s.get('org/data', { type: 'json' })) || {};
    const sidSet = new Set((shared.students || []).map(x => x && x.id));
    const done = [], fail = [];
    for (const it of list) {
      const id2 = String(it.id || ''), sid = String(it.studentId || '');
      const a = id2 ? await s.get(`auth/${id2}`, { type: 'json' }) : null;
      if (!a || (a.role || '') !== STUDENT) { fail.push({ id: id2, err: '账号不存在或不是学生号' }); continue; }
      if (a.active === false) { fail.push({ id: id2, err: '这个号已停用' }); continue; }
      if (!sidSet.has(sid)) { fail.push({ id: id2, err: '学员档案不存在' }); continue; }
      a.studentId = sid; a.relinkedAt = Date.now();
      await s.setJSON(`auth/${id2}`, a);
      idxPut(idx, a, id2);   // ==5.51== 摘要跟着补挂走
      done.push({ id: id2, user: a.user || '' });
    }
    await s.setJSON('sys/users', idx);
    return json({ ok: true, n: done.length, done, fail });
  }

  const id = String(body.id || '');
  if (!id) return json({ error: '缺少账号 id' }, 400);
  const target = await s.get(`auth/${id}`, { type: 'json' });
  if (!target) return json({ error: '账号不存在' }, 404);
  if ((target.role || TEACHER) === SUPER) return json({ error: '首位教务的账号不能被修改' }, 403);
  /* ==5.38== 系统工作号与「系统保护」学员账号在 doUsers 里整个锁死：
     改名/改身份/停用/改密/删除全 403。它们只走 sys_acct（sys 号）与
     reset_password 之外自己的专用路 —— 巡检与看板靠它们活着，
     教务在账号页一个手滑删掉，整条巡检链就断了。 */
  if (target.role === SYS || target.sysProtected === true) {
    return json({ error: target.role === SYS
      ? '系统工作号只能在设置页「系统工作号」区块管理'
      : '这个学员账号受系统保护（巡检用），不能在这里改动' }, 403);
  }

  if (op === 'update') {
    if (body.name !== undefined) target.name = String(body.name || '').trim().slice(0, 24) || target.name;
    if (body.classIds !== undefined) target.classIds = cls;
    if (body.active !== undefined) target.active = !!body.active;
    if (body.role !== undefined) {
      /* 「总教务」不能靠改身份得到：全系统只准一个，只能由 create 那条路专门建。
         （normRole 本来就会把 office 归成 teacher，这里显式拒掉，报错更直白） */
      if (String(body.role) === OFFICE) return json({ error: '「总教务」不能靠改身份得到，只能新建一个' }, 400);
      target.role = normRole(body.role);
    }
    target.changedAt = Date.now();
    await s.setJSON(`auth/${id}`, target);
    idxPut(idx, target, id);   // ==5.51== 改名 / 改身份 / 停用 / 改带班 → 摘要同步
    await s.setJSON('sys/users', idx);
    return json({ ok: true });
  }

  if (op === 'pass') {
    const pass = String(body.pass || '');
    /* ==5.37== 被改的是学生号就 6 位起（方案A），教职仍 8 位 */
    const min = (target.role || TEACHER) === STUDENT ? STUDENT_MIN_PASS : MIN_PASS;
    if (pass.length < min) return json({ error: `密码至少 ${min} 位` }, 400);
    target.salt = randHex(16);
    target.hash = await hex(pass + '|' + target.salt);
    target.changedAt = Date.now();
    await s.setJSON(`auth/${id}`, target);
    return json({ ok: true });
  }

  if (op === 'delete') {
    target.active = false;
    target.deletedAt = Date.now();
    await s.setJSON(`auth/${id}`, target);
    idx.ids = idx.ids.filter(x => x !== id);
    idxDel(idx, id);   // ==5.51== 摘要一并摘掉
    await s.setJSON('sys/users', idx);
    return json({ ok: true });   // 数据保留，只是不能再登录
  }

  return json({ error: '未知的账号操作' }, 400);
}

/* ── 学生要给教务发消息，得先知道「发给谁」──
   学生拿不到账号列表（doUsers 要求 isStaff），所以单开这一条：
   只回教务类账号（首位教务 / 总教务 / 教务老师 / 教务兼授课）的 id 与名字，
   用户名、角色、带哪些班一概不给。授课老师不在名单里 —— 学生只发给教务。
   ⚠️ 总教务（office）在名单里：他的显示名就叫「学管办公室（大白）」，
      学生看得到 —— 用户 2026-10-02 明确选的口径。 */
async function doStaff(s, me) {
  const idx = await uidIndex(s);
  const out = [];
  for (const uid of idx.ids) {
    const a = await s.get(`auth/${uid}`, { type: 'json' });
    if (!a || a.active === false) continue;
    if (!STAFF.includes(a.role || TEACHER)) continue;
    /* 演示教务 / 演示教务兼老师 / 看板（办公室那台）不进学生的收件人名单 ——
       学生看到的收件人只有真教务。首位教务自己调这个接口时才看得到那几个。 */
    if (isDemoAcct(a) && me.role !== SUPER) continue;
    out.push({ id: uid, name: a.name || a.user || '' });
  }
  return json({ ok: true, staff: out });
}

export async function onRequestPost(context) {
  const { request } = context;
  const s = store();

  let body;
  try {
    const text = await request.text();
    body = JSON.parse(text);
    /* 客户端压过的请求（>32KB 才会压）：{_gz:1, gz:'base64'} → 先解开再当正常 body 用 */
    if (body && body._gz && body.gz) body = JSON.parse(await gunzipB64(body.gz));
  } catch { return json({ error: '请求格式不对' }, 400); }

  const action = String(body.action || 'login');

  try {
    /* 探活：前端用它判断「这个地址背后有没有服务端」，据此决定用云端还是本机模式。
       不需要令牌、不碰数据，只是一声「在」。 */
    /* _gzc:1 = 「这个后端认得客户端压过的包」。客户端探活时拿到它才敢压请求，
       免得平台哪天砍掉 DecompressionStream，压上去的服务端解不开、连登录都废掉。 */
    /* 能力探测：真的有没有这两条流，别写死 —— 写死过一次，客户端压了包、服务端解不开
       （EdgeOne 的运行时不保证有 CompressionStream / DecompressionStream）。 */
    if (action === 'hello') return json({ ok: true, service: 'liyun-workbench',
      /* ⚠️ 2026-12-11 实测：EdgeOne 的运行时里 CompressionStream / DecompressionStream
         **typeof 是 'function'，但真用起来抛 `TypeError: Param's Type Invalid`**
         （Blob().stream() 和 Response().body 两条路都试过），压缩往返根本不通。
         所以这里必须报 0 —— 曾经按「存在」判成 1，客户端压了请求、服务端解不开，
         大包推送会直接 400「请求格式不对」。宁可发大包，也不能把链路压死。 */
      _gzc: 0,
      _rt: { gz: typeof CompressionStream, ungz: typeof DecompressionStream, blob: typeof Blob } });

    /* 临时诊断（只读，不碰数据）：压缩到底成不成、失败原因是什么。
       上线后确认没问题就删掉这一段。 */
    if (action === 'gztest') {
      const out = { ok: true };
      try {
        const str = JSON.stringify({ big: 'x'.repeat(20000), t: Date.now() });
        const steps = {};
        const tryStep = (k, f) => { try { const v = f(); steps[k] = v ? 'ok' : 'null'; return v; } catch(e){ steps[k] = String(e.message||e).slice(0,80); return null; } };
        const r1 = tryStep('Response(str)', () => new Response(str));
        const r2 = r1 ? tryStep('body', () => r1.body) : null;
        const cs0 = tryStep('CompressionStream', () => new CompressionStream('gzip'));
        if (r2 && cs0) tryStep('pipeThrough', () => r2.pipeThrough(cs0));
        const t0 = Date.now();
        const gz = await gzipB64(str);
        out.steps = steps;
        out.ms = Date.now() - t0;
        out.ratio = Math.round(str.length / gz.length * 100) / 100;
        out.head = gz.slice(0, 12);
        out.back = (await gunzipB64(gz)) === str;
      } catch (e) { out.ok = false; out.err = String((e && (e.stack || e.message)) || e).slice(0, 500); }
      return json(out);
    }

    if (action === 'login' || action === 'register') return await doLogin(s, body);

    const me = await verify(s, body.token);
    if (!me) return json({ error: '登录已过期，请重新登录', code: 'AUTH' }, 401);

    if (action === 'me') return json({ ok: true, profile: me });

    if (action === 'chpass') {
      const oldPass = String(body.oldPass || '');
      const np = String(body.newPass || '');
      /* ==5.37== 学生密码 6 位起（方案A 的初始密码就是 6 位），教职仍 8 位 */
      const min = me.isStudent ? STUDENT_MIN_PASS : MIN_PASS;
      if (np.length < min) return json({ error: `新密码至少 ${min} 位` }, 400);
      const auth = await s.get(`auth/${me.id}`, { type: 'json' });
      if (!auth) return json({ error: 'NO_ACCOUNT' }, 404);
      if (await hex(oldPass + '|' + auth.salt) !== auth.hash) return json({ error: '原密码不对' }, 401);
      auth.salt = randHex(16);
      auth.hash = await hex(np + '|' + auth.salt);
      auth.changedAt = Date.now();
      await s.setJSON(`auth/${me.id}`, auth);
      return json({ ok: true, changed: true });
    }

    if (action === 'users') return await doUsers(s, me, body);

    /* 学生端「给教务发消息」的收件人名单（只教务类账号的 id + 名字） */
    if (action === 'staff') return await doStaff(s, me);

    /* 学生打卡：时间、距离、迟到全由服务端定（见 doSign） */
    if (action === 'sign') return await doSign(s, me, body);
    /* 考试抽签：教务开抽存种子，各端本地算序号（见 doDraw） */
    if (action === 'draw') return await doDraw(s, me, body);

    /* ==5.28== 数据备份 / 恢复：仅首位教务（见 doBackupDump / doBackupRestore）。
       teacher / student 走到这儿会被里面的角色校验拦成 403 ——
       这两个是写类 action，必须和其余写 action 一样把 role 校验钉死在服务端。 */
    if (action === 'backupDump') return await doBackupDump(s, me);
    if (action === 'backupRestore') return await doBackupRestore(s, me, body);

    /* ══ ==5.37== 方案A · 学生账号管理两件套（office/admin/super 才可调）══
       device_key：换设备一次性密钥的生成 / 作废 —— 码由服务端出（8 位、去 0O1I），
         教务不再手编；10 分钟有效由核销侧（action 'dev'）钉死，这里只管发与废。
       reset_password：一键重置学生密码 —— 新码服务端生成（by+6 位数字，共 8 位），
         旧密码当场作废（换 salt 重算 hash），发放卡拿新密码重打即可。
       权限口径与 doUsers 不同（那边账号改动只有 super/office）：
         主理人 2026-11-15 定的 —— 这两件 office/admin/super 三档教务都可以调。 */
    if (action === 'device_key') {
      if (!ACCT_OPS.includes(me.role)) return json({ error: '只有教务可以管换设备密钥' }, 403);
      const d = (await s.get('org/data', { type: 'json' })) || {};
      const keys = Array.isArray(d.dev_keys) ? d.dev_keys : [];
      const op = String(body.op || 'make');
      if (op === 'make') {
        const k = { id: 'dk' + Date.now().toString(36) + Math.floor(Math.random() * 36).toString(36),
                    code: genDevKey(), used: false,
                    madeAt: Date.now(), madeBy: me.name || me.user || '' };
        keys.push(k);
        d.dev_keys = keys;
        await s.setJSON('org/data', d);
        await bumpVer(s);
        return json({ ok: true, code: k.code, id: k.id, ttl: DEVKEY_TTL });
      }
      if (op === 'revoke') {
        const k = keys.find(x => x && x.id === String(body.id || ''));
        if (!k) return json({ error: '没找到这枚密钥' }, 404);
        if (!k.used) {
          k.used = true;
          k.usedBy = (me.name || me.user || '') + '（作废）';
          k.usedAt = Date.now();
          k._u = Date.now();    // 同 'dev' 核销：改 _u 让教务端本地副本合并时认服务端的新状态
        }
        d.dev_keys = keys;
        await s.setJSON('org/data', d);
        await bumpVer(s);
        return json({ ok: true });
      }
      /* ==5.64== 删除：只删「已经没用的」（已用 / 已作废 / 已过期）。
         有效期内还在等学生输的那枚一律不许删 —— 那等于绕过「作废」，
         学生手上拿着的码会静默失效，比明说「已作废」更糟。
         ⚠️ 必须打墓碑（_d + _u）而不是把数组成员滤掉：教务端本地留着一份副本，
         pull 是「按 id 合并、_u 新的赢」，滤掉的那种在本地合并时会被旧副本顶回来
         （实测删了没反应）。墓碑带上新 _u，本地才会认这条已经没了。
         删的只是这枚码本身，设备授权记在 auth.devId，已经登记过的设备不受影响。 */
      if (op === 'purge' || op === 'purgeDead') {
        const now = Date.now();
        const isDead = k => !!k && !k._d && (k.used === true || now - (Number(k.madeAt) || 0) > DEVKEY_TTL);
        const bury = k => { k._d = true; k._u = now; };
        if (op === 'purge') {
          const id = String(body.id || '');
          const k = keys.find(x => x && x.id === id && !x._d);
          if (!k) return json({ error: '没找到这枚密钥' }, 404);
          if (!isDead(k)) return json({ error: '这枚还在有效期内，先用「作废」' }, 400);
          bury(k);
          d.dev_keys = keys;
          await s.setJSON('org/data', d);
          await bumpVer(s);
          return json({ ok: true, left: keys.filter(x => x && !x._d).length });
        }
        let removed = 0;
        keys.forEach(k => { if (isDead(k)) { bury(k); removed++; } });
        d.dev_keys = keys;
        await s.setJSON('org/data', d);
        await bumpVer(s);
        return json({ ok: true, removed, left: keys.filter(x => x && !x._d).length });
      }
      return json({ error: '未知的密钥操作' }, 400);
    }
    /* ══ ==5.60== 统一登记口令 ══
       集训期学生第一次上手，一晚上几十个人要登记设备，一枚一枚生成 10 分钟密钥
       根本发不过来。教务在这里设一个口令 + 截止时间，全体学生拿同一个口令登记，
       每个账号限用一次（核销记在 auth 记录的 passDevAt，见 action 'dev'）。 */
    if (action === 'dev_pass') {
      if (!ACCT_OPS.includes(me.role)) return json({ error: '只有教务可以设登记口令' }, 403);
      const d = (await s.get('org/data', { type: 'json' })) || {};
      const op = String(body.op || 'get');
      if (op === 'get') return json({ ok: true, pass: d.dev_pass || null });
      if (op === 'clear') {
        delete d.dev_pass;
        await s.setJSON('org/data', d);
        await bumpVer(s);
        return json({ ok: true, pass: null });
      }
      if (op === 'set') {
        const code = String(body.code || '').trim();
        if (!/^[A-Za-z0-9_-]{4,24}$/.test(code)) {
          return json({ error: '口令 4–24 位，只能用字母、数字、下划线' }, 400);
        }
        const until = Number(body.until || 0);
        if (!(until > Date.now())) return json({ error: '截止时间要晚于现在' }, 400);
        d.dev_pass = { code, until, madeAt: Date.now(), madeBy: me.name || me.user || '' };
        await s.setJSON('org/data', d);
        await bumpVer(s);
        return json({ ok: true, pass: d.dev_pass });
      }
      return json({ error: '未知的口令操作' }, 400);
    }
    /* ══ ==5.60== 释放学生已登记的设备 ══
       真实诉求：学生旧手机丢了/换了，说「我登录要密钥」—— 教务一键放回「一台都没登记」，
       他新手机再登就是第一台，直接放行，不用发密钥。
       只清 devmap（这个账号登记过哪几台），不动 auth、不动密码、不动口令次数。
       ⚠️ 绝不遍历全库：2026-11-23 第一版写过 op:'all' 挨个读 42 个 auth + 42 个 devmap，
       直接把 EdgeOne Blob 打成 504（sys/users 都读不出来，教务端账号页当场挂）。
       现在只认显式 id 列表，一次最多 20 个，调用方自己分批。 */
    if (action === 'dev_reset') {
      if (!ACCT_OPS.includes(me.role)) return json({ error: '只有教务能释放学生设备' }, 403);

      const clearOne = async id1 => {
        try {
          const target = id1 ? await s.get(`auth/${id1}`, { type: 'json' }) : null;
          if (!target || (target.role || '') !== STUDENT) return -1;
          const m = (await s.get(`devmap/${id1}`, { type: 'json' })) || { devs: [] };
          const n = Array.isArray(m.devs) ? m.devs.length : 0;
          if (n) await s.setJSON(`devmap/${id1}`, { devs: [] });
          return n;
        } catch (e) { return -2; }   /* 单条读失败别连累整批 */
      };

      if (Array.isArray(body.list) && body.list.length) {
        if (body.list.length > 20) return json({ error: '一次最多 20 个账号' }, 400);
        let n = 0, people = 0, failed = 0;
        for (const id1 of body.list) {
          const r = await clearOne(String(id1 || ''));
          if (r < 0) failed++; else { n += r; if (r) people++; }
        }
        return json({ ok: true, scope: 'batch', cleared: n, people, failed });
      }

      const id1 = String(body.id || '');
      if (!id1) return json({ error: '要指定账号，或传 list 批量' }, 400);
      const target = await s.get(`auth/${id1}`, { type: 'json' });
      if (!target) return json({ error: '账号不存在' }, 404);
      if ((target.role || '') !== STUDENT) return json({ error: '只用于学生账号' }, 403);
      const m = (await s.get(`devmap/${id1}`, { type: 'json' })) || { devs: [] };
      const n = Array.isArray(m.devs) ? m.devs.length : 0;
      await s.setJSON(`devmap/${id1}`, { devs: [] });
      return json({ ok: true, scope: 'one', cleared: n, name: target.name || target.user || '' });
    }
    if (action === 'reset_password') {
      if (!ACCT_OPS.includes(me.role)) return json({ error: '只有教务可以重置学生密码' }, 403);
      const id = String(body.id || '');
      const target = id ? await s.get(`auth/${id}`, { type: 'json' }) : null;
      if (!target) return json({ error: '账号不存在' }, 404);
      if ((target.role || TEACHER) !== STUDENT) {
        return json({ error: '一键重置只用于学生账号，教职账号去「老师管理」里改' }, 403);
      }
      /* ==5.38== 系统保护学员（巡检探针号）密码不重置：
         探针密码记在巡检配置里，随手一重置整条打卡探针就断了 */
      if (target.sysProtected === true) {
        return json({ error: '这个学员账号受系统保护（巡检用），不能一键重置' }, 403);
      }
      const pass = stuPass();
      target.salt = randHex(16);
      target.hash = await hex(pass + '|' + target.salt);
      target.changedAt = Date.now();
      target.resetBy = me.name || me.user || '';
      await s.setJSON(`auth/${id}`, target);
      return json({ ok: true, pass });
    }

    /* ══ ==5.38== 系统工作号管理（sys_acct）══
       super/office 专用：list（列出全部 sys 号）/ create（新建一个 sys 号）/ delete（软删）。
       不走 doUsers —— 那边把 sys 目标整个锁死了；sys 号的进出只有这一条门，
       普通「老师管理」与批量建号永远造不出 sys 号（normRole 会把 sys 归成 teacher）。 */
    if (action === 'sys_acct') {
      if (!(me.role === SUPER || me.role === OFFICE)) {
        return json({ error: '只有首位教务与总教务能管理系统工作号' }, 403);
      }
      const op = String(body.op || 'list');
      const idx = await uidIndex(s);
      if (op === 'list') {
        const out = [];
        for (const uid of idx.ids) {
          const a = await s.get(`auth/${uid}`, { type: 'json' });
          if (!a || a.role !== SYS) continue;
          out.push({ id: uid, user: a.user || '', name: a.name || a.user || '',
                     board: a.board === true, active: a.active !== false,
                     createdAt: a.createdAt || 0 });
        }
        return json({ ok: true, users: out });
      }
      if (op === 'create') {
        const nu = canonUser(body.user);
        const bad = userErr(nu);
        if (bad) return json({ error: bad }, 400);
        const pass = String(body.pass || '');
        if (pass.length < MIN_PASS) return json({ error: `密码至少 ${MIN_PASS} 位` }, 400);
        const uid = await hex('u|' + nu);
        if (await s.get(`auth/${uid}`, { type: 'json' })) return json({ error: '这个用户名已经存在' }, 400);
        const salt = randHex(16);
        const rec = {
          salt, hash: await hex(pass + '|' + salt), role: SYS,
          name: String(body.name || nu).trim().slice(0, 24) || nu,
          classIds: [], active: true, user: nu, createdAt: Date.now(), createdBy: me.id,
        };
        if (body.board === true) rec.board = true;   // 看板那台电脑的号保留 board 标记（设备额度走另一套）
        await s.setJSON(`auth/${uid}`, rec);
        if (!idx.ids.includes(uid)) idx.ids.push(uid);
        idxPut(idx, rec, uid);
        await s.setJSON('sys/users', idx);
        return json({ ok: true, id: uid });
      }
      /* ==5.45== op:'pass' 重置系统工作号密码（主理人 2026-11-22 找不到入口拍板补）：
         仅 super（与 sys_acct 的 list/create 对 office 开放的语义区分开 —— 改密码
         属于「动凭据」，只给首位教务）；只改 hash 不碰其他字段，幂等可重复跑。
         salt 沿用原值（与 doUsers 的 pass 分支同款写法，登录校验口径一致）。 */
      if (op === 'pass') {
        if (me.role !== SUPER) return json({ error: '只有首位教务能重置系统号密码' }, 403);
        const id = String(body.id || '');
        const target = id ? await s.get(`auth/${id}`, { type: 'json' }) : null;
        if (!target) return json({ error: '账号不存在' }, 404);
        if (target.role !== SYS) return json({ error: '这个账号不是系统工作号' }, 400);
        const pass = String(body.pass || '');
        if (pass.length < MIN_PASS) return json({ error: `密码至少 ${MIN_PASS} 位` }, 400);
        target.hash = await hex(pass + '|' + target.salt);
        await s.setJSON(`auth/${id}`, target);
        return json({ ok: true });
      }
      if (op === 'delete') {
        const id = String(body.id || '');
        const target = id ? await s.get(`auth/${id}`, { type: 'json' }) : null;
        if (!target) return json({ error: '账号不存在' }, 404);
        if (target.role !== SYS) return json({ error: '这个账号不是系统工作号' }, 400);
        target.active = false;
        target.deletedAt = Date.now();
        await s.setJSON(`auth/${id}`, target);
        idx.ids = idx.ids.filter(x => x !== id);
        idxDel(idx, id);
        await s.setJSON('sys/users', idx);
        return json({ ok: true });
      }
      return json({ error: '未知的系统工作号操作' }, 400);
    }

    /* ══ ==5.38== 存量迁移（migrate_sys）══ super 专用、幂等可重复跑：
       ① 「教务系统巡检账号」（teacher）→ role:sys
       ② 看板专用号（board:true，名字「看板（…）」）→ role:sys（board 标记保留）
       ③ 「巡检学员」（student）→ 保留 student，加 sysProtected:true，
          并给它挂的学员档案也打 sysProtected（档案的 classId 清空 → 自动退出
          一切按班统计的口径：考勤应到、名册班级人数、量化都按班取人）。
       已经在目标状态的账号原样跳过 —— 重跑不产生任何新改动。 */
    if (action === 'migrate_sys') {
      /* ==5.41== 开学日一次性迁移通道已于 2026-11-22 执行完毕并拆除：通道开启期间
         （v121 → v122）用一次性 48hex 令牌代跑了存量迁移（巡检号/看板号 → sys），
         主理人事先明确授权、本人不点按钮；本版恢复仅 super 可调。迁移幂等可重复跑，
         super 在设置页「系统工作号」区块仍可随时重跑核对。 */
      if (me.role !== SUPER)
        return json({ error: '只有首位教务能跑系统工作号迁移' }, 403);
      const idx = await uidIndex(s);
      const changed = [], skipped = [];
      const all = [];
      for (const uid of idx.ids) {
        const a = await s.get(`auth/${uid}`, { type: 'json' });
        if (a && a.active !== false) all.push({ uid, a });
      }
      const findByUser = u => all.find(x => x.a.user === canonUser(u));

      /* ① 巡检账号：teacher → sys（super/office/看板号绝不误伤 —— 只认这个用户名） */
      const probe = findByUser('教务系统巡检账号');
      if (probe) {
        if (probe.a.role === SYS) skipped.push({ user: probe.a.user, note: '已是 sys' });
        else {
          probe.a.role = SYS;
          probe.a.classIds = [];
          probe.a.migratedAt = Date.now();
          await s.setJSON(`auth/${probe.uid}`, probe.a);
          changed.push({ user: probe.a.user, from: 'teacher', to: SYS });
        }
      } else skipped.push({ user: '教务系统巡检账号', note: '不存在，跳过' });

      /* ② 看板号：board:true（或老名字前缀「看板（」）→ sys，board 标记原样保留 */
      for (const { uid, a } of all) {
        if (a.role !== SYS && (a.board === true || String(a.name || '').indexOf('看板（') === 0)) {
          const wasRole = a.role || TEACHER;
          a.role = SYS;
          a.classIds = [];
          a.migratedAt = Date.now();
          await s.setJSON(`auth/${uid}`, a);
          changed.push({ user: a.user, from: wasRole, to: SYS, note: '看板号，board 标记保留' });
        } else if (a.role === SYS && a.board === true) {
          skipped.push({ user: a.user, note: '看板号已是 sys' });
        }
      }

      /* ③ 巡检学员：student 角色保留，加 sysProtected；学员档案同步打标 + 清班级 */
      const stu = findByUser('巡检学员');
      if (stu) {
        if (stu.a.role !== STUDENT) {
          skipped.push({ user: stu.a.user, note: '不是学生账号，跳过' });
        } else if (stu.a.sysProtected === true) {
          skipped.push({ user: stu.a.user, note: '已是系统保护' });
        } else {
          stu.a.sysProtected = true;
          stu.a.migratedAt = Date.now();
          await s.setJSON(`auth/${stu.uid}`, stu.a);
          changed.push({ user: stu.a.user, note: 'student + sysProtected' });
          const d = (await s.get('org/data', { type: 'json' })) || {};
          const rec = (Array.isArray(d.students) ? d.students : [])
            .find(x => x && x.id === (stu.a.studentId || ''));
          if (rec) {
            if (rec.sysProtected !== true || rec.classId) {
              rec.sysProtected = true;
              delete rec.classId;
              rec._u = Date.now();
              d.students = (d.students || []).map(x => (x && x.id === rec.id) ? rec : x);
              await s.setJSON('org/data', d);
              await bumpVer(s);
              changed.push({ user: rec.name || rec.id, note: '学员档案 sysProtected + 退出班级统计' });
            } else skipped.push({ user: rec.name || rec.id, note: '档案已保护' });
          }
        }
      } else skipped.push({ user: '巡检学员', note: '不存在，跳过' });

      /* ==5.51== 迁移改的是 role / sysProtected / classIds —— 摘要一次性跟上 */
      for (const { uid, a } of all) idxPut(idx, a, uid);
      await s.setJSON('sys/users', idx);
      return json({ ok: true, changed, skipped });
    }

    /* ── 学生设备绑定 ──
       一个学生账号最多两台设备；第一台登进去的那台是「认证设备」。
       在这两台之外登录，必须拿教务给的一次性密钥 —— 否则学生之间互相
       换着打卡就没法防了（「我帮你打」是打卡最大的漏洞）。
       判定全在服务端：前端藏按钮不算数，密钥也只在服务端核销。 */
    if (action === 'dev') {
      /* 释放看板号的设备登记（首位教务 / 总教务在设置页点一次）。跟「自己是哪个号」无关，
         所以单独放在最前面判 —— 不能被下面的 skip 分支吞掉。 */
      if (String(body.op || '') === 'reset') {
        if (!(me.role === SUPER || me.role === OFFICE)) {
          return json({ error: '只有首位教务与总教务能释放看板设备' }, 403);
        }
        await s.setJSON('sys/bddev', { devs: [] });
        return json({ ok: true, released: true, limit: BOARD_DEV_LIMIT });
      }
      /* 看板号：登记成一台就放行、满了就挡住（见 boardDev）。
         别的教务 / 老师号没有这一摊，照旧跳过 —— 现在只看角色，不看 dev 带没带。 */
      if (me.board !== true && !me.isStudent) return json({ ok: true, skip: true });
      const dev = String(body.dev || '').slice(0, 64);
      if (!dev) return json({ error: '拿不到这台设备的标识' }, 400);
      if (me.board === true) return await boardDev(s, me, dev, body);

      /* 两道门，任何一道没过都要教务的密钥：
         ① 换设备 —— 一个学生账号最多两台，第一台登的那台是认证设备；
         ② 换账号 —— 同一台设备上换别的学生账号登录（不然学生拿同学手机互相打卡）。
         只查「换设备」的话，学生用自己已登记的手机退出再登同学的号，照样畅通无阻。 */
      const map = (await s.get(`devmap/${me.id}`, { type: 'json' })) || { devs: [] };
      if (!Array.isArray(map.devs)) map.devs = [];
      const knownDev = map.devs.indexOf(dev) >= 0;

      /* devacct/{设备}：这台设备上放行过的学生账号 */
      const da = (await s.get(`devacct/${dev}`, { type: 'json' })) || { uids: [] };
      if (!Array.isArray(da.uids)) da.uids = [];
      const knownAcct = da.uids.indexOf(me.id) >= 0;

      if (knownDev && knownAcct) return json({ ok: true, bound: true, devs: map.devs.length });

      /* 全新账号 + 从没登过学生的设备：直接登记放行。
         不这样的话，新账号第一次登录就被自己的门挡在外面，谁也进不去。 */
      if (!map.devs.length && !da.uids.length) {
        map.devs = [dev]; map.first = dev;
        await s.setJSON(`devmap/${me.id}`, map);
        da.uids = [me.id];
        await s.setJSON(`devacct/${dev}`, da);
        return json({ ok: true, bound: true, first: true, devs: 1 });
      }

      const key = String(body.key || '').trim();
      if (!key) {
        /* 没给密钥：只告诉前端「要密钥」和是哪一道，不透露别的设备/账号是谁 */
        return json({ ok: false, needKey: true,
                      newDevice: !knownDev, switchAccount: !knownAcct,
                      devs: map.devs.length });
      }
      const d = (await s.get('org/data', { type: 'json' })) || {};

      /* 登记这台设备（密钥门的三条路最后都走这里）：
         设备最多两台，满了挤掉后来那台（第一台是认证设备，永远留着）；
         这台设备记住这个号，下次再登同一个号就不用再要密钥。 */
      const bindDev = async () => {
        let replaced = false;
        if (!knownDev){
          if (map.devs.length >= 2){ map.devs = [map.devs[0], dev]; replaced = true; }
          else map.devs.push(dev);
          if (!map.first) map.first = dev;
          await s.setJSON(`devmap/${me.id}`, map);
        }
        if (!knownAcct){
          da.uids.push(me.id);
          if (da.uids.length > 5) da.uids = da.uids.slice(-5);
          await s.setJSON(`devacct/${dev}`, da);
        }
        return replaced;
      };

      const keys = Array.isArray(d.dev_keys) ? d.dev_keys : [];
      const hit = keys.find(k => k && String(k.code || '').trim() === key && !k.used);
      if (!hit){
        /* ==5.60== 统一登记口令：集训期教务在设置页设一个口令 + 截止时间
           （见 action dev_pass），全体学生都能拿它登记自己那台设备。
           约束：① 只在截止前有效；② **每个学生账号只能用它一次** ——
           用过的账号记在 auth 记录的 passDevAt 上，第二次必须找教务单独要密钥。
           这样既不用一晚上生成 39 枚码，也不至于一个口令无限次换设备刷号。 */
        const dp = d.dev_pass;
        const sameCode = dp && dp.code && String(dp.code).trim().toLowerCase() === key.toLowerCase();
        if (sameCode && Date.now() < Number(dp.until || 0)){
          const auth = await s.get(`auth/${me.id}`, { type: 'json' });
          if (!auth) return json({ error: '账号不存在' }, 404);
          if (auth.passDevAt) {
            return json({ error: '这个口令你已经用过了，再换设备要找老师单独要一枚密钥' }, 403);
          }
          auth.passDevAt = Date.now();
          auth.passDevIp = '';   /* 不记设备指纹原文，只留用了没 */
          await s.setJSON(`auth/${me.id}`, auth);
          const replaced = await bindDev();
          return json({ ok: true, bound: true, replaced, passUsed: true,
                        switchAccount: !knownAcct, devs: map.devs.length });
        }
        return json({ error: '密钥不对，或者已经被用过了' }, 403);
      }
      /* ==5.37== 方案A：密钥 10 分钟有效 —— 过期的当作不存在，逼着走「重新生成」 */
      if (Date.now() - (hit.madeAt || 0) > DEVKEY_TTL) {
        return json({ error: '密钥已过期（10 分钟有效），找教务重新生成一枚' }, 403);
      }
      hit.used = true; hit.usedBy = me.name || me.user || ''; hit.usedAt = Date.now();
      /* ⚠️ 这一下必须改 _u：教务那边本地也存着同一条（还没用），
         不改时间戳的话合并时两边 _u 一样，教务刷新后仍然看到「还没用」，
         还以为密钥能再用一次。 */
      hit._u = Date.now();
      d.dev_keys = keys;
      await s.setJSON('org/data', d);
      await bumpVer(s);

      /* 设备与账号登记 —— 与「统一口令」那条路共用 bindDev（见上） */
      const replaced = await bindDev();
      return json({ ok: true, bound: true, replaced,
                    switchAccount: !knownAcct, devs: map.devs.length });
    }
    /* 屏幕（看板 / 打卡管理）上要显示的动态码：6 位、30 秒一换，由服务端密钥派生，
       学生端算不出来，所以码不下发给学生端（学生只能在屏幕前当场看/当场扫）。
       顺便把 serverNow 和 left 一起给回去 —— 客户端拿它校时，倒计时跟服务端是同一个。 */
    if (action === 'code') {
      if (me.isStudent) return json({ error: '学生端不需要动态码' }, 403);
      const now = Date.now();
      return json({
        ok: true,
        code: await codeAt(await secret(s), Math.floor(now / CODE_WINDOW_MS)),
        fixed: false, serverNow: now,
        left: CODE_WINDOW_MS - (now % CODE_WINDOW_MS),
        window: CODE_WINDOW_MS, len: CODE_LEN,
      });
    }

    if (action === 'pull') {
      /* ==9.15== 先比版本戳。一致（且没跨日）就直接 return，
         一个字节的 org/data 都不读 —— 这是省流量的全部要害。 */
      const day = todayCN();
      /* 版本戳是「加速器」不是「必需品」：读它失败就当没有，老路照走，绝不让 pull 挂掉 */
      let ver = null;
      try { ver = (await s.get('org/ver', { type: 'json' })) || null; } catch(e){ ver = null; }
      const since = String(body.since || '');
      if (ver && ver.v && ver.day === day && since && ver.v === since) {
        const personal0 = (await s.get(`data/${me.id}`, { type: 'json' })) || {};
        return json({ ok: true, unchanged: true, ver: ver.v, profile: me, personal: personal0, serverNow: Date.now() });
      }

      const shared = (await s.get('org/data', { type: 'json' })) || {};
      /* ==12.11== 分批拉取：这一包是全系统唯一的大响应（现在 ~928KB 明文）。
         手机弱网下一次拉不完，撞上 20 秒超时 → 超时重试 → 界面永远「同步中」
         （主理人 2026-12-11 报的问题，压缩在 EdgeOne 上不可用，只能拆包）。
         按 key 排序切成 ≤180KB 一批，客户端 Sync.pull 循环取完才落版本戳；
         中途断了只是白拉，不会把半包当成「已同步」。 */
      const PART = 180 * 1024;
      const part = Math.max(0, Math.min(99, parseInt(body.part || 0, 10) || 0));

      /* 惰性结算只在第一批做（写盘动作，别每批都跑一遍） */
      if (part === 0 && settlePendingSigns(shared, Date.now())) await s.setJSON('org/data', shared);
      /* 版本号：同一天沿用旧戳（否则每次 pull 都刷新，变成永远"有变化"）；
         跨日或初次访问才换新戳，保证惰性结算每天至少跑一回。 */
      if (part === 0) {
        const nextVer = (ver && ver.v && ver.day === day) ? ver.v : stampVer();
        if (!ver || ver.v !== nextVer || ver.day !== day) {
          try { await s.setJSON('org/ver', { v: nextVer, day }); } catch(e){}
        }
      }
      const personal = (await s.get(`data/${me.id}`, { type: 'json' })) || {};
      /* serverNow：客户端拿它校正本地时钟偏差，学生看到的倒计时和办公室的钟是同一个 */
      const out = Object.assign({}, filterShared(shared, me));   // 拷一层：filterShared 对教务是原样返回，别把 owner 写进真数据
      out.owner = await ownerCard(s);

      /* 按体积切批（key 排序保证两次请求切出来的是同一套批次） */
      const keys = Object.keys(out).sort();
      const batches = [];
      let cur = {}, curN = 0;
      for (const k of keys){
        const sz = JSON.stringify({ [k]: out[k] }).length;
        if (curN && curN + sz > PART) { batches.push(cur); cur = {}; curN = 0; }
        cur[k] = out[k]; curN += sz;
        if (curN >= PART) { batches.push(cur); cur = {}; curN = 0; }
      }
      if (Object.keys(cur).length) batches.push(cur);
      if (!batches.length) batches.push({});
      const total = batches.length;
      if (part >= total) return json({ error: '分批越界', code: 'PART' }, 400);

      const res = { ok: true, profile: me, shared: batches[part], serverNow: Date.now(),
                    part, total, more: part < total - 1 };
      if (part === 0) res.personal = personal;      // 个人数据只跟第一批回
      if (part === total - 1) res.ver = (ver && ver.v) || '';   // 版本戳只在最后一批给
      return json(res);
    }

    if (action === 'push') {
      const raw = JSON.stringify(body.shared || {});
      if (raw.length > MAX_BYTES) {
        return json({ error: '数据太大了（超过 900KB）。图片类内容不要参与同步' }, 413);
      }
      const serverShared = (await s.get('org/data', { type: 'json' })) || {};
      const mine = sanitizePush(body.shared, me, serverShared);
      const mergedShared = mergeAll(serverShared, mine);
      /* ==9.15== 真有变化才写盘 + 换版本戳。以前 init() 里「先 pull 再 push」
         每次都白写一遍 500KB，写一次就是一次 Blob 传输量；没变化就只读现有戳。 */
      const changed = JSON.stringify(mergedShared) !== JSON.stringify(serverShared);
      let ver;
      if (changed){
        await s.setJSON('org/data', mergedShared);
        ver = stampVer();
        try { await s.setJSON('org/ver', { v: ver, day: todayCN() }); } catch(e){}
      } else {
        let cur = null;
        try { cur = (await s.get('org/ver', { type: 'json' })) || null; } catch(e){ cur = null; }
        ver = (cur && cur.v) ? cur.v : stampVer();
        if (!cur || !cur.v) { try { await s.setJSON('org/ver', { v: ver, day: todayCN() }); } catch(e){} }
      }

      const mergedPersonal = mergeAll((await s.get(`data/${me.id}`, { type: 'json' })) || {}, body.personal || {});
      await s.setJSON(`data/${me.id}`, mergedPersonal);

      /* ==9.15== 只回版本戳 + 机构身份卡，不再把 395KB 整包回给客户端。
         push 的发起方本地本来就是最新的，它要的只是「推上去了」这个确认；
         别的端的新改动由下一轮 pull 带回去（那一步已经是增量了）。
         owner 必须留着：学生端三处落款靠它把老师真名换成机构名。 */
      return json({ ok: true, profile: me, ver, owner: await ownerCard(s) });
    }

    return json({ error: '未知操作' }, 400);
  } catch (e) {
    return json({ error: '服务出错：' + (e && e.message ? e.message : '未知原因') }, 500);
  }
}

/** 浏览器预检 */
export function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    },
  });
}
