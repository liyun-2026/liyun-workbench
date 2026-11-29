#!/usr/bin/env python3
"""集训周报（每周一张）· 生成器
   用法： python3 test/weekly_report.py [数据json] [输出png]
   默认： test/.shots/weekly_data.json  →  ~/Desktop/砺蕴教务系统/周报.png

数据格式（只喂数字，文案/版式都在本文件里）：
{
  "week_no": 1,
  "from": "2026-11-23", "to": "2026-11-29",
  "total": 38,
  "classes": [
    {"name": "考前 05 班", "n": 17, "score": 112,
     "att": "97.5", "sign": "99.5", "night": "98"}
  ]
}
口径（主理人 2026-11-29 定稿）：
  · 两张班级卡 + 班级本周量化分大数字 + 三列百分比（出勤率 / 打卡率 / 晚自习过关）
  · 明细行、口径说明、「异常」区一律不要
  · 品牌用博艺圆章原色（藏青）+ 「博艺教务系统」
"""
import json, base64, subprocess, sys, os
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                       # 砺蕴工作台
SEAL = os.path.join(os.path.dirname(ROOT), '砺蕴素材', '博艺圆章_原色.png')
OUT_DIR = os.path.join(os.path.dirname(ROOT))      # 砺蕴教务系统

data_path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '.shots', 'weekly_data.json')
out_png = sys.argv[2] if len(sys.argv) > 2 else os.path.join(OUT_DIR, '周报.png')

D = json.load(open(data_path, encoding='utf-8'))
seal = 'data:image/png;base64,' + base64.b64encode(open(SEAL, 'rb').read()).decode()

def cn(d):                                          # 2026-11-23 → 11-23
    return d[5:]

CN_NUM = {1:'一',2:'二',3:'三',4:'四',5:'五',6:'六',7:'七',8:'八',9:'九',10:'十',
          11:'十一',12:'十二',13:'十三',14:'十四',15:'十五',16:'十六'}
def wk(n):                                          # 1 → 一（宋体里阿拉伯数字和汉字混排很跳）
    return CN_NUM.get(int(n), str(n))

def short(name):                                    # 考前 05 班 → 05 班（页眉里省字）
    return name.replace('考前', '').replace('  ', ' ').strip()

def card(c):
    return f'''<div class="ov">
      <div class="ovt">{c['name']}<span>{c['n']} 人</span></div>
      <div class="score"><b>{c['score']}</b><em>本周班分</em></div>
      <div class="ovg">
        <div><b>{c['att']}<i>%</i></b><em>出勤率</em></div>
        <div><b>{c['sign']}<i>%</i></b><em>打卡率</em></div>
        <div><b>{c['night']}<i>%</i></b><em>晚自习过关</em></div>
      </div>
    </div>'''

HTML = f'''<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>集训第{wk(D['week_no'])}周 · 考勤记录</title>
<style>
  *{{box-sizing:border-box;margin:0;padding:0}}
  body{{width:640px;background:#f7f5f0;color:#20201c;
    font-family:-apple-system,"PingFang SC","Hiragino Sans GB",sans-serif;-webkit-font-smoothing:antialiased}}
  .sheet{{padding:44px 40px 34px;background:radial-gradient(120% 46% at 50% 0%,#fff 0%,#f7f5f0 62%)}}
  .brand{{display:flex;align-items:center;gap:11px;margin-bottom:22px}}
  .seal{{width:38px;height:38px;display:block}}
  .bt1{{font-family:"Songti SC",serif;font-size:13.5px;letter-spacing:.14em}}
  .bt2{{font-size:8.5px;letter-spacing:.16em;color:#a09a8c;margin-top:2px}}
  .tag{{margin-left:auto;font-size:10px;letter-spacing:.06em;color:#b08a45;border:1px solid #e5d5b4;
    border-radius:99px;padding:3px 9px}}
  h1{{font-family:"Songti SC",serif;font-size:29px;font-weight:600;letter-spacing:.02em}}
  h1 em{{font-style:normal;color:#a9884f}}
  .meta{{margin-top:9px;font-size:12px;color:#7c766a}}
  .meta b{{color:#20201c;font-weight:600}}
  .rule{{height:1px;background:linear-gradient(90deg,#c9ab7c,#e6dcc7 60%,transparent);margin:20px 0 22px}}
  .ovrow{{display:flex;gap:14px}}
  .ov{{flex:1;background:#fff;border:1px solid #ece7db;border-radius:16px;padding:18px 20px 20px}}
  .ovt{{font-family:"Songti SC",serif;font-size:15px;display:flex;align-items:baseline;gap:7px}}
  .ovt span{{font-size:10px;color:#a09a8c;font-family:-apple-system,sans-serif}}
  .score{{margin-top:14px;display:flex;align-items:baseline;gap:8px}}
  .score b{{font-family:"Songti SC",Georgia,serif;font-size:46px;font-weight:600;line-height:1;color:#a9884f}}
  .score em{{font-style:normal;font-size:11px;color:#9a9488;letter-spacing:.04em}}
  .ovg{{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;margin-top:18px;padding-top:15px;
    border-top:1px dashed #ece7db}}
  .ovg b{{font-family:"Songti SC",Georgia,serif;font-size:20px;font-weight:600}}
  .ovg i{{font-style:normal;font-size:9.5px;color:#8a8478;margin-left:1px}}
  .ovg em{{display:block;font-style:normal;font-size:10px;color:#9a9488;margin-top:2px}}
  .foot{{margin-top:28px;padding-top:13px;border-top:1px solid #e6e0d2;display:flex;justify-content:flex-end}}
  .stamp{{font-family:"Songti SC",serif;font-size:9.5px;color:#b08a45;letter-spacing:.1em;border:1px solid #e5d5b4;
    border-radius:8px;padding:5px 9px;text-align:center;line-height:1.5;white-space:nowrap}}
</style></head><body><div class="sheet">
  <div class="brand">
    <img class="seal" src="{seal}">
    <div><div class="bt1">博艺教务系统</div><div class="bt2">ERUDITART · EAS</div></div>
    {'' if D.get('real') else '<div class="tag">预览样张 · 数字为示例</div>'}
  </div>
  <h1>集训<em>第{wk(D['week_no'])}周</em> · 考勤记录</h1>
  <div class="meta"><b>{D['from']}（周一）— {cn(D['to'])}（周日）</b> · {' / '.join(short(c['name']) for c in D['classes'])} · 共 {D['total']} 人</div>
  <div class="rule"></div>
  <div class="ovrow">{''.join(card(c) for c in D['classes'])}</div>
  <div class="foot"><div class="stamp">第 {wk(D['week_no'])} 周<br>共 1 页</div></div>
</div></body></html>'''

tmp_html = os.path.join(HERE, '.shots', 'weekly_report.html')
os.makedirs(os.path.dirname(tmp_html), exist_ok=True)
open(tmp_html, 'w', encoding='utf-8').write(HTML)
tmp_png = os.path.join(HERE, '.shots', 'weekly_report_raw.png')
subprocess.run(['node', os.path.join(HERE, 'html2png.mjs'), tmp_html, tmp_png, '640', '2'],
               cwd=ROOT, check=True)

# 裁掉底部空白（html2png 出的是固定 1200 CSS 高）
im = Image.open(tmp_png).convert('RGB'); a = np.array(im).astype(np.int16)
bg = np.median(a[-20:].reshape(-1, 3), axis=0)
rows = np.where((np.abs(a - bg).sum(axis=2) > 14).sum(axis=1) > 3)[0]
bottom = min(a.shape[0], rows.max() + 40) if len(rows) else a.shape[0]
im.crop((0, 0, a.shape[1], bottom)).save(out_png)
print('✅ ' + out_png + '  ' + str(im.crop((0, 0, a.shape[1], bottom)).size))
