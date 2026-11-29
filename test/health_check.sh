#!/usr/bin/env bash
# 砺蕴教务系统 健康巡检脚本
# 用法: bash test/health_check.sh
# 退出码: 0=OVERALL OK, 1=OVERALL FAIL
#
# ==5.38== 巡检关注点重塑（主理人 2026-11-15 拍板）——
#   ① 全部「提示化」，永不过红：域名到期、首页慢（CDN 已知因素）、后端慢一律
#      [正常]/[提示]。唯一例外 = SSL 剩 ≤10 天（自动续期失败的兜底）与「服务不可用」。
#   ② 删「当日打卡人数/无打卡」检查（==5.28== 那套退役）：集训期主理人自己每天看，
#      巡检不报这个，连提示都去掉。
#   ③ 新增「打卡通道探针」（本轮核心）：监控高峰期会不会卡顿/打不上卡。
#      手段 = 预期拒绝探测 —— 用巡检学生账号提交一枚必然错误的动态码，
#      服务端在写任何数据之前就把它拒掉（sync.js doSignInner：codeCheck →
#      BADCODE 400 直接 return，org/data 零写入）。拿到结构化拒绝 =
#      打卡通道活着、逻辑正常、耗时可信，且**绝不污染真实打卡数据**（绝不真打卡）。
#   ④ OVERALL 语义（最终口径）：FAIL 只有四条 ——
#      服务不可用（首页非200/hello异常/标题或解析异常）/ 打卡高峰探针失败 /
#      登录接口 5xx（服务端存储或数据库异常，任何时段都算，不看高峰窗口）/ SSL 剩≤10天。
#      探针在非高峰期的「慢、超时」一律只 [提示]。
#   ⑤ 高峰窗口：配置文件 ~/Desktop/砺蕴教务系统/.health-config.json（可选），
#      格式 {"peakWindows": ["11:30-13:30","17:30-19:00"]}；当前时刻落在窗口内时
#      探针措辞加「高峰期」前缀，探针失败（含凭据失效导致探针跑不成）→ [严重]+FAIL+ALERT。
#      凭据：.health-credentials.json 可选键 stu_user / stu_pass（专用巡检学生账号：
#      在名册给「巡检学员」档案单独建一个学生号，别用真人学员的号）。
#      未配置 → 探针 [跳过]（汇报里说明配置方法）。
#   ⑥ 延迟趋势留痕：每轮把 首页/后端/探针 耗时追加到
#      ~/Desktop/砺蕴教务系统/.health-history.jsonl（一行一个 JSON：t/homeMs/helloMs/
#      probeMs/peak），超过 5000 行自动裁掉最旧的，供简报做趋势对比。
#   ⑦ DNS 污染检测（==5.38== 2026-11-20 虚惊教训：Mac 本机 DNS 被路由器 DHCP 下发的
#      假 DNS 污染，返回假 IP + 302 垃圾站，「打不开网站」但站点完好）——
#      本机 dig vs DoH 权威（223.5.5.5，兜底 119.29.29.29）对照：
#      · IP 集合不一致或 CNAME 不匹配 *.pages.dnsoe4.com → [提示] 本机网络 DNS 被污染
#        （站点本身正常），并改用权威 IP curl --resolve 直连重测全部站点检查，
#        直连 200 = 站点活着，OVERALL 不降级；探针段此场景 [跳过]（无法跨污染网络探测）。
#      · 权威 IP 直连 200 才算「站点活着」；DoH 两个源都拿不到 IP → 按本机解析继续测
#        （无法翻案），本机测挂即 FAIL；权威 IP 直连也挂 → FAIL（站点真故障）。
#   DOMAIN 可用 LIYUN_HEALTH_DOMAIN 覆盖（dev 演练 / 故障注入测试用）。
#   automation 消费口径不变：grep 'ALERT' 抓报警行，行内带「类型=」与「原因=」。
set -u

DOMAIN="${LIYUN_HEALTH_DOMAIN:-https://liyun2026.top}"
# ⚠️ BSD sed 不认 \?（GNU 语法），用 bash 参数展开剥协议与路径 —— 之前 sed 方案把 HOST 截成了 "https"
HOST="${DOMAIN#*//}"; HOST="${HOST%%[:/]*}"
DATA_DIR="$HOME/Desktop/砺蕴教务系统"
CRED_FILE="$DATA_DIR/.health-credentials.json"
CONFIG_FILE="$DATA_DIR/.health-config.json"
HIST_FILE="$DATA_DIR/.health-history.jsonl"
ok=1
out=()

# ── 高峰窗口判定：读可选配置，当前北京时间落在任一窗口内 → PEAK=1 ──
PEAK=0; PEAK_WIN=""
if [ -f "$CONFIG_FILE" ]; then
  PEAK_RES=$(HC_CONFIG="$CONFIG_FILE" python3 -c '
import json, os
try:
    wins = json.load(open(os.environ["HC_CONFIG"])).get("peakWindows") or []
    import datetime
    now = (datetime.datetime.utcnow() + datetime.timedelta(hours=8)).strftime("%H:%M")
    for w in wins:
        a, b = str(w).split("-")
        if a <= now <= b or (a > b and (now >= a or now <= b)):   # 支持跨零点窗口
            print(w); break
except Exception:
    pass' 2>/dev/null)
  if [ -n "$PEAK_RES" ]; then PEAK=1; PEAK_WIN="$PEAK_RES"; fi
fi
peak_tag=""; [ "$PEAK" = "1" ] && peak_tag="高峰期 · "

# ── DNS 定性（==5.38== ⑦）：本机 dig vs DoH 权威对照，必须在所有站点检查之前跑 ——
#    污染时后面的 curl 都要改用权威 IP 直连，否则首页打到假 IP 上就是一场虚惊。
#    IP 字面量（dev 演练直连）没有 DNS 可查，整段跳过。
IS_IP=0; printf '%s' "$HOST" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' && IS_IP=1
POLLUTED=0; AUTH_IP=""; AUTH_SET=""; LOCAL_SET=""; CNAME_MODE_OK=1
RESOLVE_OPT=""; DNS_MSG=""
if [ "$IS_IP" = "0" ]; then
  # DoH 权威解析：主 223.5.5.5（/resolve），兜底 119.29.29.29（/dnsquery），各 8s 超时
  AUTH_SET=$(curl -s --max-time 8 "https://223.5.5.5/resolve?name=${HOST}&type=A" 2>/dev/null | python3 -c '
import sys, json
try:
    d = json.load(sys.stdin)
    print(" ".join(sorted(a["data"] for a in (d.get("Answer") or []) if a.get("type") == 1)))
except Exception: pass' 2>/dev/null)
  if [ -z "$AUTH_SET" ]; then
    AUTH_SET=$(curl -s --max-time 8 "https://119.29.29.29/dnsquery?name=${HOST}&type=A" 2>/dev/null | python3 -c '
import sys, json
try:
    d = json.load(sys.stdin)
    print(" ".join(sorted(x["data"] for x in (d.get("data") or []) if x.get("type") == 1)))
except Exception: pass' 2>/dev/null)
  fi
  AUTH_IP=$(printf '%s' "$AUTH_SET" | awk '{print $1}')

  # 本机解析（dig +short：CNAME 行 + A 行混在一份输出里）与 CNAME 模式校验
  local_res=$(dig +short "$HOST" A 2>/dev/null)
  LOCAL_SET=$(printf '%s\n' "$local_res" | grep -E '^([0-9]{1,3}\.){3}[0-9]{1,3}$' | sort -u | tr '\n' ' ' | sed 's/ $//')
  # CNAME 必须匹配 *.pages.dnsoe4.com —— 今晚污染时 CNAME 也可能造假，光查「存在」不够
  if printf '%s\n' "$local_res" | grep -qE '[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.pages\.dnsoe4\.com\.?([[:space:]]|$)'; then
    CNAME_MODE_OK=1
  else
    CNAME_MODE_OK=0
  fi

  if [ -z "$AUTH_SET" ]; then
    DNS_MSG="[提示] DoH 权威解析不可用（223.5.5.5 / 119.29.29.29 都超时）—— 按本机解析继续测，无法为误判翻案"
  elif [ -z "$LOCAL_SET" ]; then
    POLLUTED=1    # 权威拿得到、本机 dig 反而空 —— 本机解析已废
  elif [ "$LOCAL_SET" != "$AUTH_SET" ] || [ "$CNAME_MODE_OK" = "0" ]; then
    POLLUTED=1
  fi

  if [ "$POLLUTED" = "1" ] && [ -n "$AUTH_IP" ]; then
    RESOLVE_OPT="--resolve ${HOST}:443:${AUTH_IP}"
    EXTRA=""
    [ "$CNAME_MODE_OK" = "0" ] && EXTRA="、CNAME 不匹配 *.pages.dnsoe4.com"
    DNS_MSG="[提示] 本机网络 DNS 被污染（站点本身正常）：本机解析 ${LOCAL_SET:-空}${EXTRA}，权威（DoH）= ${AUTH_SET} —— 以下站点检查已改用权威 IP ${AUTH_IP} 直连重测"
  elif [ "$POLLUTED" = "1" ]; then
    DNS_MSG="[提示] 本机解析异常（本机 = ${LOCAL_SET:-空}）但 DoH 权威也拿不到 —— 无法直连翻案，按本机解析继续测"
    POLLUTED=0
  elif [ "$IS_IP" = "0" ] && [ -n "$AUTH_SET" ]; then
    DNS_MSG="[正常] DNS 解析与权威一致（CNAME 匹配 *.pages.dnsoe4.com，权威 = ${AUTH_SET}）"
  fi
  [ -n "$DNS_MSG" ] && out+=("$DNS_MSG")
else
  out+=("[跳过] DNS 定性与 CNAME 检查（IP 直连演练模式）")
fi

# 首页: HTTP 状态 + 响应耗时（200 即判活；慢=已知 CDN 因素，只提示，永不影响 OVERALL）
# DNS 被污染时 $RESOLVE_OPT 非空：改走权威 IP 直连 —— 打到假 IP 上的 302 垃圾站不算数
read -r code home_elapsed <<<"$(curl -s -o /dev/null -w '%{http_code} %{time_total}' --max-time 20 $RESOLVE_OPT "$DOMAIN")"
if [ "$code" = "200" ]; then
  if [ "$POLLUTED" = "1" ]; then
    out+=("[正常] 首页 HTTP=200 耗时 ${home_elapsed}s（经权威 IP ${AUTH_IP} 直连 —— 本机解析被污染不影响判活）")
  elif awk "BEGIN{exit !($home_elapsed > 10)}"; then
    out+=("[提示] 首页 HTTP=200 但响应耗时 ${home_elapsed}s（>10s，已知 CDN 出口带宽因素，服务正常）")
  elif awk "BEGIN{exit !($home_elapsed > 3)}"; then
    out+=("[正常] 首页 HTTP=200 耗时 ${home_elapsed}s（>3s 为已知 CDN 因素，不影响判活）")
  else
    out+=("[正常] 首页 HTTP=200 耗时 ${home_elapsed}s")
  fi
else
  ok=0
  out+=("[严重] 首页 HTTP=$code (期望 200)——服务不可用")
fi

hello=$(curl -s --max-time 20 $RESOLVE_OPT -w '\n%{time_total}' -X POST "$DOMAIN/api/sync" \
  -H 'content-type: application/json' -d '{"action":"hello"}')
hello_body="${hello%$'\n'*}"
hello_time="${hello##*$'\n'}"
if printf '%s' "$hello_body" | grep -q '"ok":true'; then
  if awk "BEGIN{exit !($hello_time > 3)}"; then
    out+=("[提示] 后端探活 hello 正常但耗时 ${hello_time}s（>3s，服务正常）")
  else
    out+=("[正常] 后端探活 hello 正常 耗时 ${hello_time}s")
  fi
else
  ok=0
  out+=("[严重] 后端探活 hello 异常: ${hello_body}——服务不可用")
fi

# SSL 证书检查（python ssl：强制域名匹配 + 剩余天数）——11-20 空SAN坏证书事故的教训
# DNS 被污染时走权威 IP 连接（HC_AUTH_IP），server_hostname 照传真域名 —— SNI 与证书校验都正确
cert_json=$(HC_AUTH_IP="$AUTH_IP" HC_HOST="$HOST" python3 - <<'PYEOF'
import ssl, socket, datetime, json, os
r = {"ok": False}
host = os.environ.get("HC_HOST") or "liyun2026.top"
ip = os.environ.get("HC_AUTH_IP") or host     # 无权威 IP 时按本机解析走
try:
    ctx = ssl.create_default_context()
    with socket.create_connection((ip, 443), timeout=12) as s:
        with ctx.wrap_socket(s, server_hostname=host) as w:
            c = w.getpeercert()
            end = ssl.cert_time_to_seconds(c['notAfter'])
            r = {"ok": True, "days": int((end - datetime.datetime.now().timestamp())/86400),
                 "end": c['notAfter'],
                 "san": [v for k,v in c.get('subjectAltName',()) if k=='DNS']}
except Exception as e:
    r = {"ok": False, "err": str(e)[:120]}
print(json.dumps(r))
PYEOF
)
cert_ok=$(printf '%s' "$cert_json" | python3 -c 'import sys,json;d=json.load(sys.stdin);print("1" if d.get("ok") and "liyun2026.top" in (d.get("san") or []) and d.get("days",0)>0 else "0")')
cert_days=$(printf '%s' "$cert_json" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("days","?"))')
if [ "$cert_ok" != "1" ]; then
  ok=0
  out+=("[严重] SSL 证书异常：域名不匹配/验证失败（浏览器会拦截）——按 docs/ssl-renew-guide.md 手动重新申请")
elif [ "$cert_days" -le 10 ]; then
  ok=0
  out+=("[严重] SSL 证书仅剩 ${cert_days} 天且未自动续期——按 docs/ssl-renew-guide.md 手动重新申请")
elif [ "$cert_days" -le 20 ]; then
  out+=("[提示] SSL 证书剩 ${cert_days} 天（平台应在到期前15天自动续期）")
else
  out+=("[正常] SSL 证书域名匹配，剩 ${cert_days} 天")
fi

title=$(curl -s --max-time 20 $RESOLVE_OPT "$DOMAIN" | grep -o '<title>[^<]*</title>')
if printf '%s' "$title" | grep -q '砺蕴2026'; then
  out+=("[正常] 标题标记存在")
else
  ok=0
  out+=("[严重] 标题标记异常: ${title}——服务不可用")
fi

# ── 打卡通道探针（==5.38== 本轮核心，零数据写入的预期拒绝探测）──
# 流程：stu_user/stu_pass login 换令牌 → action=sign 提交 code=000000（必然错）
#   → 服务端应回 BADCODE 结构化拒绝（400）且 org/data 零写入。
#   登录 + 提交两步总耗时 = 探针耗时。
# 判定（OVERALL 只认「打卡高峰探针失败」这一条新指标）：
#   BADCODE/EXPIRED     = 探针成功；≤2s [正常]、2~5s [提示]、>5s 视同失败；
#   凭据登录失败(AUTH)  = 巡检账号过期 → 非高峰 [提示]，高峰 [严重] FAIL+ALERT（巡检瞎了）；
#   登录接口 5xx(SERVER) = 服务端存储/数据库异常 → 任何时段 [严重] FAIL+ALERT（学生登录不了）；
#   请求失败/超时/异常  → 非高峰 [提示]，高峰 [严重] FAIL+ALERT。
PROBE_RES=$(HC_DOMAIN="$DOMAIN" HC_CRED="$CRED_FILE" python3 -c '
import json, os, time, urllib.request, urllib.error

def post(body, timeout=15):
    t0 = time.time()
    req = urllib.request.Request(os.environ["HC_DOMAIN"] + "/api/sync",
                                 data=json.dumps(body).encode(),
                                 headers={"content-type": "application/json"})
    try:
        r = urllib.request.urlopen(req, timeout=timeout)
        return r.status, json.loads(r.read().decode() or "{}"), (time.time() - t0) * 1000
    except urllib.error.HTTPError as e:
        try: body = json.loads(e.read().decode() or "{}")
        except Exception: body = {}
        return e.code, body, (time.time() - t0) * 1000
    except Exception as e:
        return 0, {"error": str(e)}, (time.time() - t0) * 1000

out = {"ok": False, "auth": False, "ms": 0, "code": "", "err": ""}
try:
    d = json.load(open(os.environ["HC_CRED"]))
    su, sp = d.get("stu_user"), d.get("stu_pass")
    if not su or not sp:
        out["err"] = "NO_STU_CRED"
        print(json.dumps(out)); raise SystemExit
except Exception:
    out["err"] = "NO_STU_CRED"
    print(json.dumps(out)); raise SystemExit

s1, j1, t1 = post({"action": "login", "user": su, "pass": sp})
tok = (j1 or {}).get("token", "")
if not tok:
    # 网络层失败（连不上/超时）≠ 凭据失效 —— 标 net 走「探针失败」路径，别让高峰期误判成运维问题
    if s1 == 0:
        out["net"] = True; out["err"] = (j1 or {}).get("error", "连接失败"); out["ms"] = round(t1)
        print(json.dumps(out)); raise SystemExit
    # 服务端 5xx ≠ 凭据失效：登录接口自己挂了（存储/数据库异常），任何时段都该判失败，
    # 否则会被当成「巡检账号过期」只提示，OVERALL 假绿（2026-11-28 存储 403 事故教训）
    if s1 >= 500:
        out["server"] = True; out["err"] = (j1 or {}).get("error", f"HTTP {s1}"); out["ms"] = round(t1)
        print(json.dumps(out)); raise SystemExit
    out["auth"] = True; out["err"] = (j1 or {}).get("error", f"HTTP {s1}"); out["ms"] = round(t1)
    print(json.dumps(out)); raise SystemExit
# 凭据防呆：stu_user 必须是学生号（有 studentId）——配错成教务号的话，
# sign 会 403「不是学生」，那是凭据问题不是通道问题，别让高峰期误报服务故障
p1 = (j1 or {}).get("profile") or {}
if p1.get("role") != "student" or not p1.get("studentId"):
    out["auth"] = True; out["err"] = "stu_user 不是学生号（凭据配错了，改回学生号）"; out["ms"] = round(t1)
    print(json.dumps(out)); raise SystemExit

s2, j2, t2 = post({"action": "sign", "token": tok, "code": "000000",
                   "dev": "health-probe", "lat": 0.0, "lng": 0.0})
out["ms"] = round(t1 + t2)
out["code"] = (j2 or {}).get("code", "")
out["err"] = (j2 or {}).get("error", f"HTTP {s2}")
out["ok"] = out["code"] in ("BADCODE", "EXPIRED")   # 结构化拒绝 = 通道活着且零写入
print(json.dumps(out))' 2>/dev/null)

PROBE_KIND=""; PROBE_MS=""; PROBE_NOTE=""
# ==5.38== DNS 被污染时探针强制 [跳过]：urllib 跨不过污染网络（会打到假 IP 上），
# 权威 IP 直连已证明站点活着，OVERALL 不因探针缺测降级 —— 宁缺勿假。
if [ "$POLLUTED" = "1" ] && [ -n "$RESOLVE_OPT" ]; then
  PROBE_KIND="polluted"
elif [ -n "$PROBE_RES" ]; then
  PROBE_KIND=$(printf '%s' "$PROBE_RES" | HC_PR="$PROBE_RES" python3 -c '
import sys, json, os
d = json.loads(os.environ["HC_PR"])
if d.get("err") == "NO_STU_CRED": print("skip")
elif d.get("net"): print("fail")
elif d.get("server"): print("server")
elif d.get("auth"): print("auth")
elif d.get("ok"): print("ok")
else: print("fail")' 2>/dev/null)
  PROBE_MS=$(printf '%s' "$PROBE_RES" | HC_PR="$PROBE_RES" python3 -c 'import sys,os,json;print(json.loads(os.environ["HC_PR"]).get("ms",0))' 2>/dev/null)
  PROBE_NOTE=$(printf '%s' "$PROBE_RES" | HC_PR="$PROBE_RES" python3 -c 'import sys,os,json;print(json.loads(os.environ["HC_PR"]).get("err","") or "")' 2>/dev/null)
  # 服务端错误体常是多行 XML，压成一行、砍掉 <Error> 正文并截断，避免整段报错灌进报表
  PROBE_NOTE=$(printf '%s' "$PROBE_NOTE" | tr '\n\r\t' '   ' | sed -E 's/ *- *<\?xml.*$//; s/ +/ /g' | cut -c1-150)
fi

case "$PROBE_KIND" in
  polluted)
    PROBE_MS=""
    out+=("[跳过] 打卡通道探针 原因=本机 DNS 被污染，探测请求会打到假 IP 上 —— 权威 IP 直连已证明站点活着，恢复网络后探针自动恢复")
    ;;
  skip)
    PROBE_MS=""    # 探针没跑，history 里 probeMs 记 null
    out+=("[跳过] 打卡通道探针 原因=凭据文件没有 stu_user/stu_pass（专用巡检学生账号）——配法：名册给「巡检学员」档案单独建一个学生号，再把账号密码写进 ${CRED_FILE} 的 stu_user/stu_pass 两个键")
    ;;
  ok)
    if awk "BEGIN{exit !($PROBE_MS > 5000)}"; then
      if [ "$PEAK" = "1" ]; then ok=0
        out+=("[严重] ${peak_tag}打卡通道探针耗时 ${PROBE_MS}ms（>5s）——高峰期打不上卡，立即处理")
        out+=("ALERT 类型=打卡高峰探针失败 原因=探针耗时 ${PROBE_MS}ms 超过 5 秒（高峰窗口 ${PEAK_WIN}）")
      else
        out+=("[提示] 打卡通道探针耗时 ${PROBE_MS}ms（>5s，通道通但慢）")
      fi
    elif awk "BEGIN{exit !($PROBE_MS > 2000)}"; then
      out+=("[提示] ${peak_tag}打卡通道探针耗时 ${PROBE_MS}ms（2~5s，偏慢）")
    else
      out+=("[正常] ${peak_tag}打卡通道探针 ${PROBE_MS}ms（错误码预期拒绝，零数据写入）")
    fi
    ;;
  server)
    ok=0   # 登录接口 5xx 属服务端硬故障，任何时段都判失败，不受高峰窗口约束
    out+=("[严重] 登录接口 5xx（${PROBE_NOTE}，${PROBE_MS}ms）——学生此刻登录不了、打不上卡，立即处理")
    out+=("ALERT 类型=登录接口5xx 原因=服务端存储/数据库异常，非巡检凭据问题（与错误密码同样报错即可确认）")
    ;;
  auth)
    if [ "$PEAK" = "1" ]; then ok=0
      out+=("[严重] ${peak_tag}打卡通道探针失败：巡检学生账号登录过期（${PROBE_NOTE}）——高峰期巡检是瞎的，立即更新 ${CRED_FILE}")
      out+=("ALERT 类型=打卡高峰探针失败 原因=巡检学生账号凭据失效，高峰期（${PEAK_WIN}）无法探测打卡通道")
    else
      out+=("[提示] 打卡通道探针跳过：巡检学生账号登录过期（${PROBE_NOTE}）——更新 ${CRED_FILE} 里的 stu_pass")
    fi
    ;;
  fail)
    if [ "$PEAK" = "1" ]; then ok=0
      out+=("[严重] ${peak_tag}打卡通道探针失败（${PROBE_NOTE:-无响应}，${PROBE_MS}ms）——高峰期打卡可能打不上，立即处理")
      out+=("ALERT 类型=打卡高峰探针失败 原因=探针请求失败/超时（高峰窗口 ${PEAK_WIN}，${PROBE_MS}ms）")
    else
      out+=("[提示] 打卡通道探针失败（${PROBE_NOTE:-无响应}，${PROBE_MS}ms，非高峰期只提示）")
    fi
    ;;
  *)
    out+=("[提示] 打卡通道探针输出异常（不影响判活）")
    ;;
esac

# ── 延迟趋势留痕：一行一个 JSON，>5000 行裁掉最旧的 ──
HC_HIST="$HIST_FILE" HC_HOME="$home_elapsed" HC_HELLO="$hello_time" \
HC_PROBE="$PROBE_MS" HC_PEAK="$PEAK" python3 -c '
import json, os
try:
    rec = {"t": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
           "homeMs": round(float(os.environ["HC_HOME"]) * 1000),
           "helloMs": round(float(os.environ["HC_HELLO"]) * 1000),
           "probeMs": int(os.environ["HC_PROBE"]) if os.environ["HC_PROBE"] else None,
           "peak": os.environ["HC_PEAK"] == "1"}
    p = os.environ["HC_HIST"]
    lines = []
    if os.path.exists(p):
        with open(p) as f: lines = [l for l in f.read().splitlines() if l.strip()]
    lines.append(json.dumps(rec, ensure_ascii=False))
    if len(lines) > 5000: lines = lines[-5000:]
    with open(p, "w") as f: f.write("\n".join(lines) + "\n")
except Exception:
    pass' 2>/dev/null

printf '%s\n' "${out[@]}"
if [ "$ok" -eq 1 ]; then
  echo "OVERALL=OK"
  exit 0
else
  echo "OVERALL=FAIL"
  exit 1
fi
