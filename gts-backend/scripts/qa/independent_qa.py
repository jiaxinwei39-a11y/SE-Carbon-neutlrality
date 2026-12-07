#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
独立 QA 执行脚本 —— 城市绿色出行碳减排积分系统（QA-01 / Issue #14）

按《软件工程实验》指导书「实验四：软件测试与部署」组织：
  * 组件测试（模块测试）：基本路径法
  * 功能测试：等价类划分法
  * 并发 / 故障注入 / 差异注入 / 权限：证据化（数据库前后快照）

设计原则（独立验收，不复用开发者自测脚本）：
  * 所有 HTTP 断言与数据库核对在本脚本内重新实现；
  * 并发用 threading.Barrier 让 N 个请求同时出发，不做“碰运气”的休眠；
  * 故障注入用后端已提供的测试钩子（gts.test.fail-after-trip /
    gts.test.fail-after-redeem-spend），在独立端口实例上开启；
  * 差异注入在隔离数据库（gts_qa_iso）中直接改库，验证只读对账“只报不改”。

执行人：李金平（jipi151）本机执行；脚本由 AI 助手辅助编写，原始输出见证据 JSON。
"""

import argparse
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

# --------------------------------------------------------------------------- #
# 配置
#   仓库根目录由脚本自身位置推导（gts-backend/scripts/qa/ → 上 3 级），
#   不写死任何人的本机路径；工具优先从 JAVA_HOME / PATH 发现。
#   必设：GTS_DB_PASSWORD。可选：GTS_REPO、GTS_MYSQL、GTS_JAVA、GTS_GIT、
#   GTS_DB_HOST、GTS_DB_PORT、GTS_DB_USER。
# --------------------------------------------------------------------------- #
REPO = os.environ.get("GTS_REPO") or str(Path(__file__).resolve().parents[3])


def _find_tool(env_name, exe_name):
    """按 环境变量 → JAVA_HOME → PATH 的顺序发现可执行文件；找不到返回 None。"""
    override = os.environ.get(env_name)
    if override:
        return override if os.path.isfile(override) else None
    if env_name == "GTS_JAVA" and os.environ.get("JAVA_HOME"):
        cand = os.path.join(os.environ["JAVA_HOME"], "bin", exe_name)
        if os.path.isfile(cand):
            return cand
    return shutil.which(exe_name)


MYSQL = _find_tool("GTS_MYSQL", "mysql.exe" if os.name == "nt" else "mysql")
JAVA = _find_tool("GTS_JAVA", "java.exe" if os.name == "nt" else "java")
GIT = _find_tool("GTS_GIT", "git.exe" if os.name == "nt" else "git")
JAR = os.path.join(REPO, "gts-backend", "target", "gts-backend-1.0.0.jar")

DB_HOST = os.environ.get("GTS_DB_HOST", "127.0.0.1")
DB_PORT = os.environ.get("GTS_DB_PORT", "3306")
DB_USER = os.environ.get("GTS_DB_USER", "root")
DB_PASS = os.environ.get("GTS_DB_PASSWORD", "")

DB_MAIN = "gts_qa"
DB_ISO = "gts_qa_iso"

PORT_MAIN = 18080          # 无测试钩子，功能 + 并发 + 权限
PORT_FAIL_TRIP = 18081     # gts.test.fail-after-trip=true
PORT_FAIL_REDEEM = 18082   # gts.test.fail-after-redeem-spend=true
PORT_ISO = 18083           # 隔离库 gts_qa_iso，用于差异注入 + 对账

WORK = os.path.join(REPO, "docs", "03-qa", "evidence")

# 演示账号（口令统一 123456）
U1 = ("13800138000", "123456")   # U001 张小明，种子余额 42
U2 = ("13900139000", "123456")   # U002 李小雨，余额 0
U3 = ("13700137000", "123456")   # U003 王大力，余额 0
ADMIN = ("admin", "123456")      # U004

# --------------------------------------------------------------------------- #
# 基础设施
# --------------------------------------------------------------------------- #
RESULTS = []
PROCS = []


def log(msg):
    print("[qa] " + msg, flush=True)


def run(cmd, input_bytes=None, timeout=120):
    p = subprocess.run(cmd, input=input_bytes, stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, timeout=timeout)
    return p.returncode, p.stdout.decode("utf-8", "replace"), p.stderr.decode("utf-8", "replace")


def sql(statement, db=DB_MAIN, strip=True):
    """执行 SQL 并以 TSV 返回行列表（-N -B）。"""
    args = [MYSQL, f"-h{DB_HOST}", f"-P{DB_PORT}", f"-u{DB_USER}", f"-p{DB_PASS}",
            "--default-character-set=utf8mb4", "-N", "-B", db]
    rc, out, err = run(args, statement.encode("utf-8"))
    if rc != 0:
        raise RuntimeError(f"SQL failed: {err[:500]}")
    lines = [ln for ln in out.splitlines() if ln.strip() != ""]
    if not strip:
        return lines
    return [ln.split("\t") for ln in lines]


def sql_scalar(statement, db=DB_MAIN):
    rows = sql(statement, db)
    if not rows:
        return None
    return rows[0][0]


def sql_int(statement, db=DB_MAIN):
    v = sql_scalar(statement, db)
    return int(v) if v is not None else None


def sql_exec(statement, db=DB_MAIN):
    args = [MYSQL, f"-h{DB_HOST}", f"-P{DB_PORT}", f"-u{DB_USER}", f"-p{DB_PASS}",
            "--default-character-set=utf8mb4", db]
    rc, out, err = run(args, statement.encode("utf-8"))
    if rc != 0:
        raise RuntimeError(f"SQL exec failed: {err[:500]}")
    return out


def raw_exec(statement):
    """不指定默认库执行 SQL（用于 DROP DATABASE / SELECT VERSION 等）。"""
    args = [MYSQL, f"-h{DB_HOST}", f"-P{DB_PORT}", f"-u{DB_USER}", f"-p{DB_PASS}",
            "--default-character-set=utf8mb4"]
    rc, out, err = run(args, statement.encode("utf-8"))
    if rc != 0:
        raise RuntimeError(f"raw SQL failed: {err[:500]}")
    return out


def import_script(sql_text, db):
    """把整段 SQL（可能含 CREATE DATABASE/USE）灌给 mysql。"""
    args = [MYSQL, f"-h{DB_HOST}", f"-P{DB_PORT}", f"-u{DB_USER}", f"-p{DB_PASS}",
            "--default-character-set=utf8mb4"]
    rc, out, err = run(args, sql_text.encode("utf-8"))
    if rc != 0:
        raise RuntimeError(f"import failed for {db}: {err[:800]}")
    return out


# --------------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------------- #
def http(method, path, body=None, token=None, key=None, port=PORT_MAIN, timeout=60,
         headers=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(f"http://127.0.0.1:{port}/api{path}", data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    if key:
        req.add_header("Idempotency-Key", key)
    if headers:
        for k, v in headers.items():
            req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8", "replace")
            return r.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"code": -1, "message": raw[:200]}


def login(account, password, port=PORT_MAIN):
    st, js = http("POST", "/auth/login", {"account": account, "password": password}, port=port)
    if st == 200 and js.get("code") == 0:
        return js["data"]["token"]
    raise RuntimeError(f"login failed for {account}: HTTP {st} {js}")


def biz(st_js):
    st, js = st_js
    return {"http": st, "code": (js or {}).get("code"), "data": (js or {}).get("data"),
            "message": (js or {}).get("message")}


def code_of(st_js):
    return (st_js[1] or {}).get("code")


def data_of(st_js):
    return (st_js[1] or {}).get("data")


def now_local_str(offset_sec=0, ms=True):
    dt = datetime.now() + timedelta(seconds=offset_sec)
    if ms:
        return dt.strftime("%Y-%m-%dT%H:%M:%S.000")
    return dt.strftime("%Y-%m-%dT%H:%M:%S")


def uniq(prefix):
    return f"{prefix}-{int(time.time()*1000)}-{threading.get_ident() % 1000}"


def post_trip(token, mode, km, client_trip_id, start=None, end=None, key=None,
              port=PORT_MAIN, start_place=None, end_place=None):
    # 58 分钟窗口：既满足"结束不晚于当前时间"，又不会因为短时高速被速度校验拦下。
    end = end or now_local_str(-120)
    start = start or now_local_str(-3600)
    # 起终点默认带用例后缀：不同用例即便同方式同时间窗，也不会互相触发"同路段重复"。
    tag = client_trip_id[-8:]
    start_place = start_place or f"测试起点-{tag}"
    end_place = end_place or f"测试终点-{tag}"
    return http("POST", "/trips", {
        "clientTripId": client_trip_id, "mode": mode, "distanceKm": km,
        "startTime": start, "endTime": end, "startPlace": start_place,
        "endPlace": end_place,
    }, token=token, key=key or client_trip_id, port=port)


def redeem(token, product_id, qty, key, port=PORT_MAIN):
    return http("POST", "/mall/orders", {"productId": product_id, "quantity": qty},
                token=token, key=key, port=port)


def create_product(token, name, points, stock, port=PORT_MAIN, status_note=""):
    return http("POST", "/admin/products",
                {"name": name, "icon": "🧪", "points": points, "stock": stock,
                 "description": "QA 夹具 " + status_note},
                token=token, port=port)


def patch_product(token, pid, body, port=PORT_MAIN):
    return http("PATCH", f"/admin/products/{pid}", body, token=token, port=port)


def _num(v):
    """把接口返回值统一成 int（兼容 JSON 数字/字符串）。"""
    if v is None:
        return None
    return int(float(v))


def snapshot(db=DB_MAIN):
    """关键账户/库存/流水快照（用于前后对比证据）。账户按业务编号经 t_user 关联。"""
    def ub(business):
        return sql_int(
            "SELECT a.balance FROM t_point_account a JOIN t_user u ON u.id = a.user_id "
            f"WHERE u.user_id = '{business}'", db)
    return {
        "u1_balance": ub("U001"),
        "u2_balance": ub("U002"),
        "u3_balance": ub("U003"),
        "trips": sql_int("SELECT COUNT(*) FROM t_trip", db),
        "ledger": sql_int("SELECT COUNT(*) FROM t_point_ledger", db),
        "orders": sql_int("SELECT COUNT(*) FROM t_redemption_order", db),
        "reverse": sql_int("SELECT COUNT(*) FROM t_point_ledger WHERE type='REVERSE'", db),
    }


# --------------------------------------------------------------------------- #
# 并发
# --------------------------------------------------------------------------- #
def run_parallel(n, fn):
    barrier = threading.Barrier(n)
    results = [None] * n

    def worker(i):
        try:
            barrier.wait(timeout=30)
        except threading.BrokenBarrierError:
            pass
        try:
            results[i] = fn(i)
        except Exception as e:  # noqa: BLE001
            results[i] = {"error": repr(e)}

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return results


# --------------------------------------------------------------------------- #
# 记录
# --------------------------------------------------------------------------- #
def rec(cid, tc, group, method, title, precondition, inp, expected, actual, ok,
        evidence=None, path_id="", status=None):
    verdict = status if status is not None else ("PASS" if all(ok) else "FAIL")
    RESULTS.append({
        "id": cid, "tc": tc, "group": group, "method": method, "path_id": path_id,
        "title": title, "precondition": precondition, "input": inp,
        "expected": expected, "actual": actual, "verdict": verdict,
        "evidence": evidence or {},
    })
    log(f"  [{verdict}] {cid} {title}")


def ok_eq(name, actual, expected):
    return (name, actual == expected)


# --------------------------------------------------------------------------- #
# 用例
# --------------------------------------------------------------------------- #
class Harness:
    def __init__(self):
        self.tok = {}
        self.tok["u1"] = login(*U1)
        self.tok["u2"] = login(*U2)
        self.tok["u3"] = login(*U3)
        self.tok["admin"] = login(*ADMIN)

    # ---- A. 核算（等价类 / 基本路径） ----
    def tc01_accounting(self):
        t = self.tok["u2"]
        before = snapshot()
        cid = uniq("qa-tc01")
        st, js = post_trip(t, "BUS", 10, cid)
        d = (js or {}).get("data") or {}
        after = snapshot()
        rec("QA-TC01.1", "TC-01", "功能/等价类", "等价类", "公交10km减排1.5kg积15分",
            "U002 空账户；BUS 规则 base0.2/mode0.05/ratio10",
            "BUS 10km", "reduction=1.5, points=15, 行程+1, 流水+1, 余额15",
            f"HTTP{st} code={code_of((st,js))} reduction={d.get('reductionKg')} pts={d.get('awardedPoints')}",
            [code_of((st, js)) == 0,
             abs(float(d.get("reductionKg") or 0) - 1.5) < 1e-6,
             d.get("awardedPoints") == 15,
             after["trips"] - before["trips"] == 1,
             after["ledger"] - before["ledger"] == 1,
             after["u2_balance"] - before["u2_balance"] == 15],
            evidence={"before": before, "after": after})

    def tc02_zero_points(self):
        t = self.tok["u2"]
        before = snapshot()
        cid = uniq("qa-tc02")
        st, js = post_trip(t, "BUS", 0.333, cid)
        d = (js or {}).get("data") or {}
        after = snapshot()
        rec("QA-TC02.1", "TC-02", "功能/等价类", "等价类", "0.333km取整零分行程成功无流水",
            "U002 已有 1 条行程", "BUS 0.333km", "points=0, 行程保存, 流水不变, tripCount+1",
            f"HTTP{st} pts={d.get('awardedPoints')}",
            [code_of((st, js)) == 0, d.get("awardedPoints") == 0,
             after["trips"] - before["trips"] == 1,
             after["ledger"] - before["ledger"] == 0,
             after["u2_balance"] - before["u2_balance"] == 0],
            evidence={"before": before, "after": after})

    def tc03_factor_above_base(self):
        t = self.tok["u2"]
        sql_exec("UPDATE t_carbon_rule SET mode_factor=0.300000000 WHERE rule_id='R-2026-11-WALK'")
        try:
            before = snapshot()
            cid = uniq("qa-tc03")
            st, js = post_trip(t, "WALK", 5, cid)
            d = (js or {}).get("data") or {}
            after = snapshot()
            rec("QA-TC03.1", "TC-03", "功能/等价类", "等价类", "实际因子高于基准减排与积分为0",
                "夹具：WALK mode_factor 0.3 > base 0.2", "WALK 5km",
                "reduction=0, points=0, 行程保存, 流水不变",
                f"HTTP{st} reduction={d.get('reductionKg')} pts={d.get('awardedPoints')}",
                [code_of((st, js)) == 0, str(d.get("reductionKg")).startswith("0"),
                 d.get("awardedPoints") == 0,
                 after["ledger"] - before["ledger"] == 0],
                evidence={"before": before, "after": after})
        finally:
            sql_exec("UPDATE t_carbon_rule SET mode_factor=0.000000000 WHERE rule_id='R-2026-11-WALK'")

    def tc04_invalid_params(self):
        t = self.tok["u2"]
        cases = [
            ("QA-TC04.1", "里程精度>3位小数", {"mode": "BUS", "distanceKm": 12.3456, "startTime": now_local_str(-120), "endTime": now_local_str(-60), "startPlace": "A", "endPlace": "B"}, 40010),
            ("QA-TC04.2", "里程=0", {"mode": "BUS", "distanceKm": 0, "startTime": now_local_str(-120), "endTime": now_local_str(-60), "startPlace": "A", "endPlace": "B"}, 40010),
            ("QA-TC04.3", "非法方式", {"mode": "PLANE", "distanceKm": 5, "startTime": now_local_str(-120), "endTime": now_local_str(-60), "startPlace": "A", "endPlace": "B"}, 40000),
            ("QA-TC04.4", "起点为空", {"mode": "BUS", "distanceKm": 5, "startTime": now_local_str(-120), "endTime": now_local_str(-60), "startPlace": " ", "endPlace": "B"}, 40000),
            ("QA-TC04.5", "结束早于开始", {"mode": "BUS", "distanceKm": 5, "startTime": now_local_str(-60), "endTime": now_local_str(-120), "startPlace": "A", "endPlace": "B"}, 40011),
            ("QA-TC04.6", "结束在未来", {"mode": "BUS", "distanceKm": 5, "startTime": now_local_str(-120), "endTime": now_local_str(120), "startPlace": "A", "endPlace": "B"}, 40011),
            # 精度合法但超出上限：200.001 是 3 位小数，必须命中"超过 200km"分支而不是精度分支
            ("QA-TC04.7", "里程超上限200.001(精度合法)", {"mode": "BUS", "distanceKm": 200.001, "startTime": now_local_str(-120), "endTime": now_local_str(-60), "startPlace": "A", "endPlace": "B"}, 40010),
        ]
        for cid, title, body, exp in cases:
            body = dict(body, clientTripId=uniq("qa-tc04"))
            st, js = http("POST", "/trips", body, token=t, key=uniq("qa-tc04"))
            rec(cid, "TC-04", "功能/等价类", "等价类", title, "U002", json.dumps(body, ensure_ascii=False),
                f"code={exp}", f"HTTP{st} code={code_of((st,js))}", [code_of((st, js)) == exp])
        # 上限边界 200km 应被接受（BUS 200km：减排 30kg、积分 300）
        # 时间窗给足 24 小时，避免 200km 在短时窗内被判超速（速度校验先于里程语义之外的一切）
        cid = uniq("qa-tc04")
        st, js = post_trip(t, "BUS", 200, cid, start=now_local_str(-24 * 3600), end=now_local_str(-3600))
        d = (js or {}).get("data") or {}
        rec("QA-TC04.8", "TC-04", "功能/等价类", "等价类", "里程上限边界200km接受",
            "U002", "BUS 200km", "code=0 且 points=300", f"HTTP{st} pts={d.get('awardedPoints')}",
            [code_of((st, js)) == 0, d.get("awardedPoints") == 300])

    def tc05_rule_boundary(self):
        t = self.tok["u2"]
        # 夹具：把旧 SUBWAY 规则截断到 2026-11-20 00:00，插入新版本（左闭右开边界）。
        # 期望值从库里的实际因子算出来，避免 seed 参数调整（如地铁 0.04→0.03）后用例硬编码失效。
        from decimal import Decimal, ROUND_FLOOR
        row = sql("SELECT base_factor, mode_factor, points_ratio FROM t_carbon_rule WHERE rule_id='R-2026-11-SUBWAY'")[0]
        base, mode_f, ratio_old = Decimal(row[0]), Decimal(row[1]), Decimal(row[2])
        ratio_new = Decimal("20")
        km = Decimal("10")
        exp_old = int((km * (base - mode_f) * ratio_old).to_integral_value(rounding=ROUND_FLOOR))
        exp_new = int((km * (base - mode_f) * ratio_new).to_integral_value(rounding=ROUND_FLOOR))
        sql_exec("UPDATE t_carbon_rule SET effective_to='2026-11-20 00:00:00' WHERE rule_id='R-2026-11-SUBWAY'")
        sql_exec("INSERT INTO t_carbon_rule (rule_id,mode,base_factor,mode_factor,points_ratio,effective_from,effective_to,version,status,change_reason) "
                 "VALUES ('R-QA-SUBWAY-V2','SUBWAY',%s,%s,%s,'2026-11-20 00:00:00',NULL,'R-QA-V2','ACTIVE','QA夹具')" % (base, mode_f, ratio_new))
        cid1 = uniq("qa-tc05")
        st1, js1 = post_trip(t, "SUBWAY", 10, cid1, start="2026-11-19T23:30:00", end="2026-11-19T23:59:59")
        d1 = (js1 or {}).get("data") or {}
        rec("QA-TC05.1", "TC-05", "组件/基本路径", "基本路径", "规则左闭右开-旧区间末刻",
            "旧 SUBWAY 规则止于 2026-11-20 00:00（因子取自库内实际值）", "SUBWAY 10km end=11-19 23:59:59",
            f"用旧规则 ratio={ratio_old} → {exp_old}分",
            f"pts={d1.get('awardedPoints')} ratio={d1.get('pointsRatio')}",
            [code_of((st1, js1)) == 0, d1.get("awardedPoints") == exp_old,
             Decimal(str(d1.get("pointsRatio") or 0)) == ratio_old])
        cid2 = uniq("qa-tc05")
        st2, js2 = post_trip(t, "SUBWAY", 10, cid2, start="2026-11-19T23:50:00", end="2026-11-20T00:00:00")
        d2 = (js2 or {}).get("data") or {}
        rec("QA-TC05.2", "TC-05", "组件/基本路径", "基本路径", "规则左闭右开-新区间起点(左闭)",
            "同上", "SUBWAY 10km end=11-20 00:00:00", f"用新规则 ratio={ratio_new} → {exp_new}分",
            f"pts={d2.get('awardedPoints')} ratio={d2.get('pointsRatio')} ver={d2.get('ruleVersion')}",
            [code_of((st2, js2)) == 0, d2.get("awardedPoints") == exp_new,
             Decimal(str(d2.get("pointsRatio") or 0)) == ratio_new])
    def tc06_no_rule(self):
        t = self.tok["u2"]
        before = snapshot()
        cid = uniq("qa-tc06")
        st, js = post_trip(t, "BUS", 5, cid, start="2020-01-01T00:00:00", end="2020-01-01T00:30:00")
        after = snapshot()
        rec("QA-TC06.1", "TC-06", "组件/基本路径", "基本路径", "无可用规则拒绝",
            "U002", "BUS 5km end=2020-01-01", "40905 且不落库",
            f"HTTP{st} code={code_of((st,js))}",
            [code_of((st, js)) == 40905, after["trips"] - before["trips"] == 0],
            evidence={"before": before, "after": after})

    def tc07_idempotency(self):
        t = self.tok["u2"]
        before = snapshot()
        cid = uniq("qa-tc07")
        # 重放要求"同键同输入"：起止时间必须固定复用，不能每次调用重新取当前时间，
        # 否则两次请求跨秒就会变成"同键异输入"，导致用例偶发失败。
        start, end = now_local_str(-3600), now_local_str(-120)
        st1, js1 = post_trip(t, "BUS", 10, cid, start=start, end=end)
        tid1 = ((js1 or {}).get("data") or {}).get("tripId")
        st2, js2 = post_trip(t, "BUS", 10, cid, start=start, end=end)
        tid2 = ((js2 or {}).get("data") or {}).get("tripId")
        mid = snapshot()
        rec("QA-TC07.1", "TC-07", "组件/基本路径", "基本路径", "同键同输入重放返回原结果",
            "U002", f"同 clientTripId 两次相同 BUS 10km（start={start} end={end}）",
            "两次 code=0 且 tripId 相同、只落 1 条、只加一次分",
            f"tid1={tid1} tid2={tid2} 行程增量={mid['trips']-before['trips']} 流水增量={mid['ledger']-before['ledger']}",
            [code_of((st1, js1)) == 0, code_of((st2, js2)) == 0, tid1 == tid2,
             mid["trips"] - before["trips"] == 1, mid["ledger"] - before["ledger"] == 1,
             mid["u2_balance"] - before["u2_balance"] == 15])
        st3, js3 = post_trip(t, "BUS", 12, cid, start=start, end=end)
        rec("QA-TC07.2", "TC-07", "组件/基本路径", "基本路径", "同键异输入拒绝",
            "U002 已有 cid", "同 clientTripId 改里程 12km", "40904 且不新增行程",
            f"HTTP{st3} code={code_of((st3,js3))}",
            [code_of((st3, js3)) == 40904])
        # 并发同键（所有线程复用同一组起止时间）
        cidc = uniq("qa-tc07c")
        cstart, cend = now_local_str(-3600), now_local_str(-120)
        res = run_parallel(8, lambda i: post_trip(t, "BUS", 10, cidc, start=cstart, end=cend, key=cidc))
        codes = sorted(str((r[1] or {}).get("code")) for r in res)
        tids = {((r[1] or {}).get("data") or {}).get("tripId") for r in res}
        tids = {x for x in tids if x}
        after = snapshot()
        rec("QA-TC07.3", "TC-07", "并发", "并发屏障", "并发同键只入账一次",
            "U002", "8 线程同 clientTripId 同时上报 BUS 10km",
            "8 个 code=0、distinct tripId=1、行程+1、流水+1、余额+15",
            f"codes={codes} distinctTripIds={len(tids)}",
            [codes.count("0") == 8, len(tids) == 1,
             after["trips"] - mid["trips"] == 1, after["ledger"] - mid["ledger"] == 1,
             after["u2_balance"] - mid["u2_balance"] == 15],
            evidence={"before": mid, "after": after})

    # ------------------------------------------------------------------ #
    # TC-31 防刷分：短时速度边界 / 并发同路段 / 历史行程幂等回放
    # ------------------------------------------------------------------ #
    def tc31_antifarm(self):
        t = self.tok["u2"]

        # 31.1 短时但速度合理：5km / 240s = 75 km/h ≤ 78 km/h（公交上限），应放行。
        start, end = now_local_str(-300), now_local_str(-60)
        cid1 = uniq("qa-tc31a")
        st1, js1 = post_trip(t, "BUS", 5, cid1, start=start, end=end)
        d1 = (js1 or {}).get("data") or {}
        rec("QA-TC31.1", "TC-31", "并发/防刷分", "边界值", "短时行程速度合理时放行",
            "BUS 5km 用时 240s（75km/h）", f"start={start} end={end}",
            "code=0 且正常发分（5km*0.15*10=7 分）",
            f"HTTP{st1} code={code_of((st1, js1))} pts={d1.get('awardedPoints')}",
            [code_of((st1, js1)) == 0, d1.get("awardedPoints") == 7])

        # 31.2 同上里程但用时 230s = 78.3 km/h > 78 km/h → 40910，且不落库/不加分。
        before = snapshot()
        start2, end2 = now_local_str(-290), now_local_str(-60)
        cid2 = uniq("qa-tc31b")
        st2, js2 = post_trip(t, "BUS", 5, cid2, start=start2, end=end2)
        after = snapshot()
        rec("QA-TC31.2", "TC-31", "并发/防刷分", "边界值", "超过合理速度被拒绝且不落库",
            "BUS 5km 用时 230s（78.3km/h）", f"start={start2} end={end2}",
            "code=40910，行程/流水/余额均不变",
            f"HTTP{st2} code={code_of((st2, js2))} trips+{after['trips']-before['trips']}",
            [code_of((st2, js2)) == 40910,
             after["trips"] - before["trips"] == 0,
             after["ledger"] - before["ledger"] == 0,
             after["u2_balance"] - before["u2_balance"] == 0],
            evidence={"before": before, "after": after})

        # 31.3 并发同路段：同一用户、同方式、同起终点、同时间窗，但每线程换一个 clientTripId。
        # 幂等键挡不住这种"改个 id 再来一次"，必须靠事务内的业务查重串行化兜住。
        before3 = snapshot()
        base_place = uniq("qa-tc31c")
        cstart, cend = now_local_str(-3600), now_local_str(-120)

        def one(i):
            cid = f"{base_place}-{i}"
            return post_trip(t, "BUS", 10, cid, start=cstart, end=cend,
                             key=cid, start_place="并发起点-X", end_place="并发终点-Y")

        res = run_parallel(6, one)
        codes = sorted(str((r[1] or {}).get("code")) for r in res)
        after3 = snapshot()
        rec("QA-TC31.3", "TC-31", "并发/防刷分", "并发屏障", "并发提交同一路段只入账一次",
            "同一用户同方式同起终点同时间窗", "6 线程各自不同 clientTripId 同时上报 BUS 10km",
            "恰好 1 个 code=0、其余 40911；行程+1、流水+1、余额+15",
            f"codes={codes} trips+{after3['trips']-before3['trips']} ledger+{after3['ledger']-before3['ledger']}",
            [codes.count("0") == 1, codes.count("40911") == 5,
             after3["trips"] - before3["trips"] == 1,
             after3["ledger"] - before3["ledger"] == 1,
             after3["u2_balance"] - before3["u2_balance"] == 15],
            evidence={"codes": codes, "before": before3, "after": after3})

        # 31.4 历史行程重试：直接落一条"2 分钟 10 公里"的历史行程（按今天的规则会超速），
        # 客户端带同样的 clientTripId 重试，必须回放原结果，不能被新加的速度校验拦成 40910。
        legacy = uniq("qa-tc31d")
        u2id = sql_int("SELECT id FROM t_user WHERE user_id='U002'")
        # 夹具时间窗必须与下面重放请求完全一致，否则同键会被判"同键异输入"（40904），
        # 那就测不到"回放绕过速度校验"这个分支了。
        sql_exec(
            "INSERT INTO t_trip (trip_id,user_id,client_trip_id,mode,distance_km,"
            "start_time,end_time,start_place,end_place,base_factor,mode_factor,points_ratio,"
            "reduction_kg,awarded_points,rule_version,status,created_at) "
            "VALUES ('%s',%d,'%s','BUS',10,"
            "'2026-01-01 00:00:00','2026-01-01 00:02:00','LEGACY-START','LEGACY-END',"
            "0.2,0.05,10,1.5,15,'R-2026-11','POINTED','2026-01-01 00:02:00')"
            % (uniq("TR-LEGACY"), u2id, legacy))
        before4 = snapshot()
        st4, js4 = post_trip(t, "BUS", 10, legacy,
                             start="2026-01-01T00:00:00", end="2026-01-01T00:02:00",
                             start_place="LEGACY-START", end_place="LEGACY-END")
        after4 = snapshot()
        rec("QA-TC31.4", "TC-31", "并发/防刷分", "历史", "旧行程重试回放原结果不被速度校验拦",
            "夹具：库里已有 2 分钟 10 公里的历史行程（300km/h）",
            "同 clientTripId 带原始时间窗重试",
            "code=0 且返回原 tripId；行程/流水/余额均不变（不是 40910）",
            f"HTTP{st4} code={code_of((st4, js4))} 行程+{after4['trips']-before4['trips']}",
            [code_of((st4, js4)) == 0,
             ((js4 or {}).get("data") or {}).get("tripId") is not None,
             after4["trips"] - before4["trips"] == 0,
             after4["ledger"] - before4["ledger"] == 0,
             after4["u2_balance"] - before4["u2_balance"] == 0],
            evidence={"before": before4, "after": after4})

        # 31.5 跨账户并发：两个不同账户同时上报完全相同的路段与时间窗。
        # 行锁只锁各自的 t_user 行，二者不该互相阻塞；若查重用了 FOR UPDATE，
        # RR 下的索引间隙锁会让这两个本来无关的事务互相等待甚至死锁。
        # 同一轮跑 3 次（每次换起终点，避免同账户自己撞 40911），任一轮失败即判失败。
        rounds_ok = []
        before5 = snapshot()
        for r in range(3):
            cstart, cend = now_local_str(-3600), now_local_str(-120)
            tag = uniq(f"qa-tc31e{r}")

            def cross(i, tag=tag, cstart=cstart, cend=cend):
                tok = self.tok["u1"] if i == 0 else self.tok["u2"]
                return post_trip(tok, "BUS", 10, f"{tag}-u{i}", start=cstart, end=cend,
                                 start_place=f"CROSS-START-{tag}", end_place=f"CROSS-END-{tag}")

            res = run_parallel(2, cross)
            codes = [str((x[1] or {}).get("code")) for x in res]
            rounds_ok.append(codes.count("0") == 2)
        after5 = snapshot()
        rec("QA-TC31.5", "TC-31", "并发/防刷分", "并发屏障", "跨账户并发上报互不阻塞且各自只入账一次",
            "U001 与 U002 两个不同账户", "3 轮：两账户同时上报同方式同起终点同时间窗（各自 clientTripId）",
            "每轮两个都 code=0；行程+6、流水+6、两账户各 +45 分",
            f"rounds={rounds_ok} trips+{after5['trips']-before5['trips']} "
            f"ledger+{after5['ledger']-before5['ledger']} "
            f"u1+{after5['u1_balance']-before5['u1_balance']} u2+{after5['u2_balance']-before5['u2_balance']}",
            [all(rounds_ok),
             after5["trips"] - before5["trips"] == 6,
             after5["ledger"] - before5["ledger"] == 6,
             after5["u1_balance"] - before5["u1_balance"] == 45,
             after5["u2_balance"] - before5["u2_balance"] == 45],
            evidence={"rounds": rounds_ok, "before": before5, "after": after5})

    def tc08_isolation(self):
        t2 = self.tok["u2"]
        t3 = self.tok["u3"]
        cid = uniq("qa-tc08")
        st2, js2 = post_trip(t2, "BUS", 10, cid)
        st3, js3 = post_trip(t3, "BUS", 10, cid)
        tid2 = ((js2 or {}).get("data") or {}).get("tripId")
        tid3 = ((js3 or {}).get("data") or {}).get("tripId")
        rec("QA-TC08.1", "TC-08", "功能/等价类", "等价类", "跨用户同幂等键各自成功",
            "U002/U003", "两用户用同一 clientTripId 各报一次", "都成功且 tripId 不同",
            f"tid2={tid2} tid3={tid3}",
            [code_of((st2, js2)) == 0, code_of((st3, js3)) == 0, tid2 != tid3])
        st4, js4 = http("GET", f"/trips/{tid2}", token=t3)
        rec("QA-TC08.2", "TC-08", "权限", "越权", "读他人行程返回404不泄露",
            "U003 无权限", f"GET /trips/{tid2}", "40401", f"HTTP{st4} code={code_of((st4,js4))}",
            [code_of((st4, js4)) == 40401])

    # ---- B. 商城 / 订单 ----
    def tc09_redeem(self):
        t = self.tok["u1"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-TC09商品", 20, 2, status_note="TC09")
        pid = ((jsc or {}).get("data") or {}).get("productId")
        before = snapshot()
        st, js = redeem(t, pid, 1, uniq("qa-tc09"))
        d = (js or {}).get("data") or {}
        after = snapshot()
        stock = sql_int(f"SELECT stock FROM t_product WHERE product_id='{pid}'")
        rec("QA-TC09.1", "TC-09", "组件/基本路径", "基本路径", "兑换扣分扣库存建订单",
            "U001 余额42；商品20分库存2", "兑换 1 件", "code=0, 余额-20, 库存-1, 订单CREATED",
            f"HTTP{st} order={d.get('orderId')} status={d.get('status')} stock={stock}",
            [code_of((st, js)) == 0, after["u1_balance"] - before["u1_balance"] == -20,
             stock == 1, after["orders"] - before["orders"] == 1, d.get("status") == "CREATED"],
            evidence={"before": before, "after": after})
        oid = d.get("orderId")
        st2, js2 = http("GET", f"/orders/{oid}", token=t)
        rec("QA-TC09.2", "TC-09", "功能/等价类", "等价类", "本人可查订单详情",
            "U001", f"GET /orders/{oid}", "code=0 orderId 一致", f"HTTP{st2}",
            [code_of((st2, js2)) == 0, ((js2 or {}).get("data") or {}).get("orderId") == oid])
        st3, js3 = http("GET", f"/orders/{oid}", token=self.tok["u2"])
        rec("QA-TC09.3", "TC-09", "权限", "越权", "他人订单按不存在处理",
            "U002", f"GET /orders/{oid}", "40403", f"HTTP{st3} code={code_of((st3,js3))}",
            [code_of((st3, js3)) == 40403])

    def tc10_no_partial(self):
        t = self.tok["u1"]
        adm = self.tok["admin"]
        # 余额不足
        stc, jsc = create_product(adm, "QA-高价", 1000, 10)
        pid_hi = ((jsc or {}).get("data") or {}).get("productId")
        before = snapshot()
        st, js = redeem(t, pid_hi, 1, uniq("qa-tc10a"))
        after = snapshot()
        rec("QA-TC10.1", "TC-10", "组件/基本路径", "基本路径", "余额不足无部分扣减",
            "U001 余额约22", "兑换 1000 分商品", "40030 且余额/库存/订单均不变",
            f"HTTP{st} code={code_of((st,js))}",
            [code_of((st, js)) == 40030,
             after["u1_balance"] == before["u1_balance"],
             after["orders"] == before["orders"]],
            evidence={"before": before, "after": after})
        # 缺货
        stc2, jsc2 = create_product(adm, "QA-缺货", 1, 0)
        pid0 = ((jsc2 or {}).get("data") or {}).get("productId")
        before = snapshot()
        st2, js2 = redeem(t, pid0, 1, uniq("qa-tc10b"))
        rec("QA-TC10.2", "TC-10", "组件/基本路径", "基本路径", "缺货拒绝",
            "商品库存0", "兑换 1 件", "40901", f"HTTP{st2} code={code_of((st2,js2))}",
            [code_of((st2, js2)) == 40901])
        # 下架
        stc3, jsc3 = create_product(adm, "QA-下架", 1, 5)
        pid3 = ((jsc3 or {}).get("data") or {}).get("productId")
        patch_product(adm, pid3, {"status": "OFF"})
        st3, js3 = redeem(t, pid3, 1, uniq("qa-tc10c"))
        rec("QA-TC10.3", "TC-10", "组件/基本路径", "基本路径", "下架商品拒绝",
            "商品已下架", "兑换 1 件", "40908", f"HTTP{st3} code={code_of((st3,js3))}",
            [code_of((st3, js3)) == 40908])
        # 数量0
        st4, js4 = redeem(t, pid_hi, 0, uniq("qa-tc10d"))
        rec("QA-TC10.4", "TC-10", "组件/基本路径", "基本路径", "数量0非法",
            "U001", "兑换数量 0", "40000", f"HTTP{st4} code={code_of((st4,js4))}",
            [code_of((st4, js4)) == 40000])

    def tc11_redeem_idempotency(self):
        t = self.tok["u1"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-幂等商品", 20, 5)
        pid = ((jsc or {}).get("data") or {}).get("productId")
        key = uniq("qa-tc11")
        before = snapshot()
        st1, js1 = redeem(t, pid, 1, key)
        oid1 = ((js1 or {}).get("data") or {}).get("orderId")
        st2, js2 = redeem(t, pid, 1, key)
        oid2 = ((js2 or {}).get("data") or {}).get("orderId")
        mid = snapshot()
        rec("QA-TC11.1", "TC-11", "组件/基本路径", "基本路径", "兑换同键重放返回原订单",
            "U001", "同 Idempotency-Key 两次兑换 1 件", "两次 code=0 同 orderId、只扣一次分",
            f"oid1={oid1} oid2={oid2} 余额增量={mid['u1_balance']-before['u1_balance']}",
            [code_of((st1, js1)) == 0, code_of((st2, js2)) == 0, oid1 == oid2,
             mid["u1_balance"] - before["u1_balance"] == -20, mid["orders"] - before["orders"] == 1],
            evidence={"before": before, "after": mid})
        st3, js3 = redeem(t, pid, 2, key)
        rec("QA-TC11.2", "TC-11", "组件/基本路径", "基本路径", "同键改数量冲突",
            "U001 已有订单", "同 key 改数量 2", "40904", f"HTTP{st3} code={code_of((st3,js3))}",
            [code_of((st3, js3)) == 40904])
        # 改价后重放仍原快照
        patch_product(adm, pid, {"points": 999})
        st4, js4 = redeem(t, pid, 1, key)
        u4 = ((js4 or {}).get("data") or {}).get("unitPoints")
        rec("QA-TC11.3", "TC-11", "组件/基本路径", "基本路径", "改价后重放仍原快照单价",
            "管理员改价为999", "同 key 重放", "返回原快照 unitPoints=20", f"unitPoints={u4}",
            [code_of((st4, js4)) == 0, u4 == 20])

    def tc21_patch_decimal(self):
        """复核 #12/PR#31 评审缺陷：PATCH 小数被静默截断（1.5 积分变成 1）。"""
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-小数商品", 10, 5)
        pid = ((jsc or {}).get("data") or {}).get("productId")

        def db_state():
            rows = sql(f"SELECT points, stock FROM t_product WHERE product_id='{pid}'")
            return (int(rows[0][0]), int(rows[0][1])) if rows else (None, None)

        before = db_state()
        st1, js1 = patch_product(adm, pid, {"points": 1.5})
        after1 = db_state()
        rec("QA-TC21.1", "TC-21", "组件/基本路径", "基本路径", "PATCH 积分传小数被拒（不静默截断）",
            "商品 points=10", 'PATCH {"points":1.5}', "code=40041 且 points 仍为 10",
            f"HTTP{st1} code={code_of((st1,js1))} points {before[0]}->{after1[0]}",
            [code_of((st1, js1)) == 40041, after1[0] == before[0]])

        st2, js2 = patch_product(adm, pid, {"stock": 2.5})
        after2 = db_state()
        rec("QA-TC21.2", "TC-21", "组件/基本路径", "基本路径", "PATCH 库存传小数被拒",
            "商品 stock=5", 'PATCH {"stock":2.5}', "code=40042 且 stock 仍为 5",
            f"HTTP{st2} code={code_of((st2,js2))} stock {after1[1]}->{after2[1]}",
            [code_of((st2, js2)) == 40042, after2[1] == after1[1]])

        st3, js3 = patch_product(adm, pid, {"points": 10, "stock": 2.5})
        after3 = db_state()
        rec("QA-TC21.3", "TC-21", "组件/基本路径", "基本路径", "混合合法+非法一字段都不改",
            "商品 points=10 stock=5", 'PATCH {"points":10,"stock":2.5}',
            "code=40042 且 points/stock 均未变",
            f"HTTP{st3} code={code_of((st3,js3))} points={after3[0]} stock={after3[1]}",
            [code_of((st3, js3)) == 40042, after3 == after2])

        st4, js4 = patch_product(adm, pid, {"points": 2.0})
        after4 = db_state()
        rec("QA-TC21.4", "TC-21", "组件/基本路径", "基本路径", "整数值小数字面量按整数接受",
            "商品 points=10", 'PATCH {"points":2.0}', "code=0 且 points=2",
            f"HTTP{st4} code={code_of((st4,js4))} points={after4[0]}",
            [code_of((st4, js4)) == 0, after4[0] == 2])

    def tc22_post_decimal(self):
        """#14 待办复核：POST 新增商品传 1.5 积分是否被静默截断为 1。
        PATCH 更新（TC-21）已修，本用例单独验证 POST 新增入口。"""
        adm = self.tok["admin"]
        st, js = http("POST", "/admin/products",
                      {"name": "QA-POST小数积分", "icon": "🧪", "points": 1.5, "stock": 2,
                       "description": "QA 复核 POST 小数"}, token=adm)
        pid = ((js or {}).get("data") or {}).get("productId")
        stored = None
        if pid:
            rows = sql(f"SELECT points FROM t_product WHERE product_id='{pid}'")
            stored = int(rows[0][0]) if rows else None
        rec("QA-TC22.1", "TC-22", "组件/基本路径", "基本路径",
            "POST 新增商品积分传小数不得静默截断",
            "admin", 'POST /admin/products {"points":1.5}',
            "code=40041，且不得落库为 1",
            f"HTTP{st} code={code_of((st,js))} productId={pid} storedPoints={stored}",
            [code_of((st, js)) == 40041, stored != 1])
        st2, js2 = http("POST", "/admin/products",
                        {"name": "QA-POST小数库存", "icon": "🧪", "points": 10, "stock": 2.5,
                         "description": "QA 复核 POST 小数"}, token=adm)
        pid2 = ((js2 or {}).get("data") or {}).get("productId")
        stored2 = None
        if pid2:
            rows2 = sql(f"SELECT stock FROM t_product WHERE product_id='{pid2}'")
            stored2 = int(rows2[0][0]) if rows2 else None
        rec("QA-TC22.2", "TC-22", "组件/基本路径", "基本路径",
            "POST 新增商品库存传小数不得静默截断",
            "admin", 'POST /admin/products {"stock":2.5}',
            "code=40042，且不得落库为 2",
            f"HTTP{st2} code={code_of((st2,js2))} productId={pid2} storedStock={stored2}",
            [code_of((st2, js2)) == 40042, stored2 != 2])

    def tc23_quantity_decimal(self):
        """复核 #14 同类修复：兑换数量传 1.5 必须被拒（不能按 1 件下单）。"""
        t = self.tok["u2"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-小数数量商品", 1, 5)
        pid = ((jsc or {}).get("data") or {}).get("productId")
        before = snapshot()
        st, js = http("POST", "/mall/orders", {"productId": pid, "quantity": 1.5},
                      token=t, key=uniq("qa-tc23"))
        after = snapshot()
        rec("QA-TC23.1", "TC-23", "组件/基本路径", "基本路径", "兑换数量传小数被拒",
            "U002；商品 1 分库存 5", 'POST /mall/orders {"quantity":1.5}',
            "code=40000 且不新增订单、不扣库存",
            f"HTTP{st} code={code_of((st,js))} 订单增量={after['orders']-before['orders']}",
            [code_of((st, js)) == 40000,
             after["orders"] == before["orders"]],
            evidence={"before": before, "after": after})

    def tc24_rule_reason(self):
        """#13 P10 复测：规则发布必须填写变更原因，并写入审计日志。"""
        adm = self.tok["admin"]
        base = {"mode": "BUS", "baseFactor": 0.2, "modeFactor": 0.05, "pointsRatio": 10}

        st, js = http("POST", "/admin/rules",
                      dict(base, effectiveFrom=now_local_str(720, ms=False)), token=adm)
        rec("QA-TC24.1", "TC-24", "组件/基本路径", "基本路径", "规则发布缺少变更原因被拒",
            "admin", 'POST /admin/rules 不带 reason', "code=40000",
            f"HTTP{st} code={code_of((st,js))} msg={(js or {}).get('message')}",
            [code_of((st, js)) == 40000])

        st2, js2 = http("POST", "/admin/rules",
                        dict(base, effectiveFrom=now_local_str(780, ms=False), reason="   "), token=adm)
        rec("QA-TC24.2", "TC-24", "组件/基本路径", "基本路径", "变更原因仅空白被拒",
            "admin", 'reason="   "', "code=40000",
            f"HTTP{st2} code={code_of((st2,js2))} msg={(js2 or {}).get('message')}",
            [code_of((st2, js2)) == 40000])

        st3, js3 = http("POST", "/admin/rules",
                        dict(base, effectiveFrom=now_local_str(840, ms=False), reason="改" * 101), token=adm)
        rec("QA-TC24.3", "TC-24", "功能/等价类", "等价类", "变更原因超过 100 字被拒",
            "admin", "reason=101 个汉字", "code=40000",
            f"HTTP{st3} code={code_of((st3,js3))} msg={(js3 or {}).get('message')}",
            [code_of((st3, js3)) == 40000])

        # 发布前先确定本次会被收口的旧规则（BUS 当前开放区间），只核对这一条的 UPDATE 日志，
        # 避免用"任意规则最新一条 UPDATE"误判通过。
        old_rows = sql("SELECT rule_id FROM t_carbon_rule WHERE mode='BUS' AND effective_to IS NULL "
                       "ORDER BY effective_from DESC LIMIT 1")
        old_rule_id = old_rows[0][0] if old_rows else None
        reason = "QA 复测：P10 变更原因落库校验"
        st4, js4 = http("POST", "/admin/rules",
                        dict(base, effectiveFrom=now_local_str(900, ms=False), reason=reason), token=adm)
        d4 = (js4 or {}).get("data") or {}
        rid = d4.get("ruleId")
        audit_create = sql("SELECT reason FROM t_audit_log WHERE biz_type='CARBON_RULE' "
                           f"AND biz_id='{rid}' AND action='CREATE' ORDER BY id DESC LIMIT 1") if rid else []
        audit_update = sql("SELECT biz_id, reason FROM t_audit_log WHERE biz_type='CARBON_RULE' "
                           f"AND biz_id='{old_rule_id}' AND action='UPDATE' ORDER BY id DESC LIMIT 1") if old_rule_id else []
        cr = audit_create[0][0] if audit_create else None
        ub = audit_update[0][0] if audit_update else None
        ur = audit_update[0][1] if audit_update else None
        rec("QA-TC24.4", "TC-24", "组件/基本路径", "基本路径", "填写原因发布成功并写入审计",
            f"admin；发布前 BUS 开放规则={old_rule_id}", f'POST /admin/rules reason="{reason}"',
            "code=0 返回 ruleId；CREATE 审计 reason=填写内容；被收口旧规则（同一 biz_id）的 UPDATE reason 含本次完整原因",
            f"code={code_of((st4,js4))} new={rid} old={old_rule_id} update_biz={ub} create_reason={cr} update_reason={ur}",
            [code_of((st4, js4)) == 0, bool(rid), cr == reason,
             old_rule_id is not None, ub == old_rule_id,
             bool(ur) and reason in ur and ur.startswith("新版本生效，结束旧区间")],
            evidence={"new_rule": rid, "closed_rule": old_rule_id, "create_reason": cr,
                      "update_reason": ur, "reason_submitted": reason})

        # 发布后可读回：规则列表里按 ruleId 找到该规则，changeReason 必须等于填写值
        st6, js6 = http("GET", "/admin/rules", token=adm)
        rules = (js6 or {}).get("data") or []
        hit = next((r for r in rules if r.get("ruleId") == rid), None)
        rec("QA-TC24.6", "TC-24", "功能/等价类", "等价类", "发布后规则列表可读回变更原因",
            "admin", "GET /admin/rules 按 ruleId 查找", "changeReason 等于本次填写值",
            f"found={bool(hit)} changeReason={(hit or {}).get('changeReason')}",
            [code_of((st6, js6)) == 0, hit is not None,
             (hit or {}).get("changeReason") == reason],
            evidence={"ruleId": rid, "changeReason": (hit or {}).get("changeReason")})

        st5, js5 = http("POST", "/admin/rules",
                        dict(base, effectiveFrom="2026-11-01T00:00:00",
                             reason="QA 复测：追溯应仍被拒"), token=adm)
        rec("QA-TC24.5", "TC-24", "组件/基本路径", "基本路径", "补原因后追溯校验仍然生效",
            "admin", "effectiveFrom=2026-11-01 + reason", "40909",
            f"HTTP{st5} code={code_of((st5,js5))}",
            [code_of((st5, js5)) == 40909])

    def tc15_cancel(self):
        t = self.tok["u1"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-取消商品", 1, 5)
        pid = ((jsc or {}).get("data") or {}).get("productId")
        st, js = redeem(t, pid, 1, uniq("qa-tc15"))
        oid = ((js or {}).get("data") or {}).get("orderId")
        bal_after_redeem = sql_int("SELECT a.balance FROM t_point_account a JOIN t_user u ON u.id=a.user_id WHERE u.user_id='U001'")
        stock_after = sql_int(f"SELECT stock FROM t_product WHERE product_id='{pid}'")
        st1, js1 = http("POST", f"/admin/orders/{oid}/cancel", {"reason": "QA取消"}, token=adm)
        bal_c = sql_int("SELECT a.balance FROM t_point_account a JOIN t_user u ON u.id=a.user_id WHERE u.user_id='U001'")
        stock_c = sql_int(f"SELECT stock FROM t_product WHERE product_id='{pid}'")
        rev = sql_int("SELECT COUNT(*) FROM t_point_ledger WHERE type='REVERSE' AND ref_id='" + oid + "'")
        rec("QA-TC15.1", "TC-15", "组件/基本路径", "基本路径", "取消返原价库存并写一笔冲正",
            "U001 已兑换 1 分订单", "管理员取消(填原因)", "code=0, 余额+1, 库存+1, 恰1笔REVERSE",
            f"余额{bal_after_redeem}->{bal_c} 库存{stock_after}->{stock_c} reverse={rev}",
            [code_of((st1, js1)) == 0, bal_c - bal_after_redeem == 1, stock_c - stock_after == 1, rev == 1])
        st2, js2 = http("POST", f"/admin/orders/{oid}/cancel", {"reason": "QA重复取消"}, token=adm)
        rev2 = sql_int("SELECT COUNT(*) FROM t_point_ledger WHERE type='REVERSE' AND ref_id='" + oid + "'")
        bal_c2 = sql_int("SELECT a.balance FROM t_point_account a JOIN t_user u ON u.id=a.user_id WHERE u.user_id='U001'")
        rec("QA-TC15.2", "TC-15", "组件/基本路径", "基本路径", "重复取消只冲正一次",
            "订单已取消", "再次取消", "code=0 原结果、余额不变、仍1笔冲正",
            f"reverse={rev2} 余额={bal_c2}",
            [code_of((st2, js2)) == 0, rev2 == 1, bal_c2 == bal_c])

    def tc16_state_machine(self):
        t = self.tok["u1"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-状态机商品", 1, 5)
        pid = ((jsc or {}).get("data") or {}).get("productId")
        # fulfill 后 cancel 拒绝
        st, js = redeem(t, pid, 1, uniq("qa-tc16a"))
        oid = ((js or {}).get("data") or {}).get("orderId")
        http("POST", f"/admin/orders/{oid}/fulfill", token=adm)
        st1, js1 = http("POST", f"/admin/orders/{oid}/cancel", {"reason": "x"}, token=adm)
        rec("QA-TC16.1", "TC-16", "组件/基本路径", "状态机", "已履约订单不能取消",
            "订单已 FULFILLED", "管理员取消", "40903", f"HTTP{st1} code={code_of((st1,js1))}",
            [code_of((st1, js1)) == 40903])
        # cancel 后 fulfill 拒绝
        st2, js2 = redeem(t, pid, 1, uniq("qa-tc16b"))
        oid2 = ((js2 or {}).get("data") or {}).get("orderId")
        http("POST", f"/admin/orders/{oid2}/cancel", {"reason": "y"}, token=adm)
        st3, js3 = http("POST", f"/admin/orders/{oid2}/fulfill", token=adm)
        rec("QA-TC16.2", "TC-16", "组件/基本路径", "状态机", "已取消订单不能履约",
            "订单已 CANCELLED", "管理员履约", "40903", f"HTTP{st3} code={code_of((st3,js3))}",
            [code_of((st3, js3)) == 40903])

    # ---- C. 并发（核心） ----
    def tc12_stock_race(self):
        t = self.tok["u3"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-并发库存", 1, 3)
        pid = ((jsc or {}).get("data") or {}).get("productId")
        before = snapshot()
        res = run_parallel(20, lambda i: redeem(t, pid, 1, uniq(f"qa-race{i}")))
        codes = [str((r[1] or {}).get("code")) for r in res]
        after = snapshot()
        stock = sql_int(f"SELECT stock FROM t_product WHERE product_id='{pid}'")
        ok0 = codes.count("0")
        ok40901 = codes.count("40901")
        rec("QA-TC12.1", "TC-12", "并发", "并发屏障", "20并发竞争3件库存恰3单",
            "U003 余额15；商品1分库存3", "20 线程同时兑换 1 件", "3 成功 17 库存不足；库存0；余额-3；订单3",
            f"codes: 0×{ok0} 40901×{ok40901}；stock={stock}；余额增量={after['u3_balance']-before['u3_balance']}；订单增量={after['orders']-before['orders']}",
            [ok0 == 3, ok40901 == 17, stock == 0,
             after["u3_balance"] - before["u3_balance"] == -3,
             after["orders"] - before["orders"] == 3],
            evidence={"before": before, "after": after, "codes": codes})

    def tc12_balance_race(self):
        t = self.tok["u3"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-并发余额", 10, 100)
        pid = ((jsc or {}).get("data") or {}).get("productId")
        before = snapshot()
        res = run_parallel(20, lambda i: redeem(t, pid, 1, uniq(f"qa-bal{i}")))
        codes = [str((r[1] or {}).get("code")) for r in res]
        after = snapshot()
        ok0 = codes.count("0")
        ok40030 = codes.count("40030")
        rec("QA-TC12.2", "TC-12", "并发", "并发屏障", "同账户余额限制只够一单",
            "U003 余额12；商品10分库存100", "20 线程同时兑换 1 件", "1 成功 19 余额不足；余额2；库存99",
            f"codes: 0×{ok0} 40030×{ok40030}；余额增量={after['u3_balance']-before['u3_balance']}",
            [ok0 == 1, ok40030 == 19,
             after["u3_balance"] - before["u3_balance"] == -10,
             after["u3_balance"] == 2],
            evidence={"before": before, "after": after, "codes": codes})

    def tc12_idem_race(self):
        t = self.tok["u3"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-并发幂等", 1, 1)
        pid = ((jsc or {}).get("data") or {}).get("productId")
        key = uniq("qa-idem-race")
        before = snapshot()
        res = run_parallel(8, lambda i: redeem(t, pid, 1, key))
        codes = [str((r[1] or {}).get("code")) for r in res]
        oids = {((r[1] or {}).get("data") or {}).get("orderId") for r in res}
        oids = {x for x in oids if x}
        after = snapshot()
        rec("QA-TC12.3", "TC-12", "并发", "并发屏障", "并发同幂等键只成一单",
            "U003 余额2；商品1分库存1", "8 线程同 Idempotency-Key 兑换", "8 个 code=0 同 orderId；1 单；1 次扣分",
            f"codes: 0×{codes.count('0')}；distinctOrders={len(oids)}；订单增量={after['orders']-before['orders']}",
            [codes.count("0") == 8, len(oids) == 1,
             after["orders"] - before["orders"] == 1,
             after["u3_balance"] - before["u3_balance"] == -1],
            evidence={"before": before, "after": after, "codes": codes})
        self._last_idem_order = next(iter(oids))

    def tc12_cancel_race(self):
        adm = self.tok["admin"]
        oid = getattr(self, "_last_idem_order", None)
        if not oid:
            # 兜底：造一个订单
            t = self.tok["u3"]
            stc, jsc = create_product(adm, "QA-取消竞争", 1, 1)
            pid = ((jsc or {}).get("data") or {}).get("productId")
            st, js = redeem(t, pid, 1, uniq("qa-cancel-race"))
            oid = ((js or {}).get("data") or {}).get("orderId")
        before = snapshot()
        res = run_parallel(2, lambda i: http("POST", f"/admin/orders/{oid}/cancel", {"reason": "并发取消"}, token=adm))
        codes = [str((r[1] or {}).get("code")) for r in res]
        after = snapshot()
        rev = sql_int(f"SELECT COUNT(*) FROM t_point_ledger WHERE type='REVERSE' AND ref_id='{oid}'")
        rec("QA-TC12.4", "TC-12", "并发", "并发屏障", "取消竞争只冲正一笔",
            "订单 CREATED", "2 线程同时取消", "2 个 code=0、恰 1 笔 REVERSE、余额只返还一次",
            f"codes={codes} reverse={rev} 余额增量={after['u3_balance']-before['u3_balance']}",
            [codes.count("0") == 2, rev == 1, after["u3_balance"] - before["u3_balance"] == 1],
            evidence={"before": before, "after": after, "codes": codes})

    def tc12_fulfill_cancel_race(self):
        t = self.tok["u3"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-履约取消竞争", 1, 2)
        pid = ((jsc or {}).get("data") or {}).get("productId")
        st, js = redeem(t, pid, 1, uniq("qa-fc-race"))
        oid = ((js or {}).get("data") or {}).get("orderId")
        res = run_parallel(2, lambda i: (
            http("POST", f"/admin/orders/{oid}/fulfill", token=adm) if i == 0
            else http("POST", f"/admin/orders/{oid}/cancel", {"reason": "竞争"}, token=adm)))
        codes = [str((r[1] or {}).get("code")) for r in res]
        status = sql_scalar(f"SELECT status FROM t_redemption_order WHERE order_id='{oid}'")
        rev = sql_int(f"SELECT COUNT(*) FROM t_point_ledger WHERE type='REVERSE' AND ref_id='{oid}'")
        ok = (codes.count("0") == 1 and codes.count("40903") == 1
              and ((status == "FULFILLED" and rev == 0) or (status == "CANCELLED" and rev == 1)))
        rec("QA-TC12.5", "TC-12", "并发", "并发屏障", "履约/取消竞争仅一个成功",
            "订单 CREATED", "1 线程履约 + 1 线程取消同时", "一个0一个40903，终态与冲正一致",
            f"codes={codes} status={status} reverse={rev}",
            [ok], evidence={"codes": codes, "status": status, "reverse": rev})

    # ---- D. 故障注入 ----
    def tc13_fault_trip(self):
        t = self.tok["u2"]
        before = snapshot()
        cid = uniq("qa-tc13")
        st, js = post_trip(t, "BUS", 10, cid, port=PORT_FAIL_TRIP)
        after = snapshot()
        rec("QA-TC13.1", "TC-13", "故障注入", "故障注入", "行程写入后失败整体回滚",
            "实例B fail-after-trip=true", "BUS 10km", "50000 且行程/流水/余额均不变",
            f"HTTP{st} code={code_of((st,js))} 行程{before['trips']}->{after['trips']} 流水{after['ledger']-before['ledger']} 余额{after['u2_balance']-before['u2_balance']}",
            [code_of((st, js)) == 50000,
             after["trips"] == before["trips"], after["ledger"] == before["ledger"],
             after["u2_balance"] == before["u2_balance"]],
            evidence={"before": before, "after": after})

    def tc13_fault_redeem(self):
        t = self.tok["u2"]
        adm = self.tok["admin"]
        stc, jsc = create_product(adm, "QA-兑换故障", 20, 3)
        pid = ((jsc or {}).get("data") or {}).get("productId")
        before = snapshot()
        stock0 = sql_int(f"SELECT stock FROM t_product WHERE product_id='{pid}'")
        st, js = redeem(t, pid, 1, uniq("qa-tc13r"), port=PORT_FAIL_REDEEM)
        after = snapshot()
        stock1 = sql_int(f"SELECT stock FROM t_product WHERE product_id='{pid}'")
        rec("QA-TC13.2", "TC-13", "故障注入", "故障注入", "兑换扣分扣库存后失败整体回滚",
            "实例C fail-after-redeem-spend=true", "U002 兑换 20 分商品 1 件",
            "50000 且余额/库存/订单/流水均不变",
            f"HTTP{st} code={code_of((st,js))} 余额增量={after['u2_balance']-before['u2_balance']} 库存{stock0}->{stock1} 订单{after['orders']-before['orders']} 流水{after['ledger']-before['ledger']}",
            [code_of((st, js)) == 50000,
             after["u2_balance"] == before["u2_balance"], stock1 == stock0,
             after["orders"] == before["orders"], after["ledger"] == before["ledger"]],
            evidence={"before": before, "after": after})

    # ---- E. 对账 ----
    def tc14_reconcile(self):
        adm = login(*ADMIN, port=PORT_ISO)
        iso = PORT_ISO
        st, js = http("GET", "/admin/reconciliation", token=adm, port=iso)
        items = ((js or {}).get("data") or {}).get("items") or []
        rec("QA-TC14.1", "TC-14", "组件/基本路径", "基本路径", "干净数据对账零差异",
            "隔离库 gts_qa_iso 干净", "GET /admin/reconciliation", "items=[]", f"items={len(items)}",
            [code_of((st, js)) == 0, len(items) == 0])
        # 注入余额差异（期望值按注入前实际余额推导，避免 seed 参数变化后硬编码失效）
        before_bal = sql_int("SELECT a.balance FROM t_point_account a JOIN t_user u ON u.id=a.user_id "
                             "WHERE u.user_id='U001'", DB_ISO)
        sql_exec("UPDATE t_point_account a JOIN t_user u ON u.id=a.user_id "
                 "SET a.balance=a.balance+100 WHERE u.user_id='U001'", DB_ISO)
        st2, js2 = http("GET", "/admin/reconciliation", token=adm, port=iso)
        items2 = ((js2 or {}).get("data") or {}).get("items") or []
        bal = sql_int("SELECT a.balance FROM t_point_account a JOIN t_user u ON u.id=a.user_id "
                      "WHERE u.user_id='U001'", DB_ISO)
        first = items2[0] if items2 else {}
        rec("QA-TC14.2", "TC-14", "差异注入", "差异注入", "注入余额差异被报出且不自动修",
            f"隔离库 U001 余额 {before_bal} +100", "GET /admin/reconciliation",
            f"报出 1 条 ACCOUNT 差异(expected {before_bal}/actual {before_bal + 100})，余额仍 {before_bal + 100}，objectId 为业务编号 U001",
            f"items={len(items2)} first={first} 余额={bal}",
            [code_of((st2, js2)) == 0, len(items2) == 1,
             first.get("objectType") == "ACCOUNT",
             str(first.get("objectId")) == "U001",
             _num(first.get("expected")) == before_bal,
             _num(first.get("actual")) == before_bal + 100,
             bal == before_bal + 100],
            evidence={"items": items2, "balance_before": before_bal, "balance_after": bal})
        # 并发对账（干净前先修正）
        sql_exec("UPDATE t_point_account a JOIN t_user u ON u.id=a.user_id "
                 "SET a.balance=a.balance-100 WHERE u.user_id='U001'", DB_ISO)
        res = run_parallel(5, lambda i: http("GET", "/admin/reconciliation", token=adm, port=iso))
        codes = [str((r[1] or {}).get("code")) for r in res]
        lens = [len(((r[1] or {}).get("data") or {}).get("items") or []) for r in res]
        rec("QA-TC14.3", "TC-14", "并发", "并发屏障", "并发对账结果一致",
            "隔离库已修正", "5 线程同时 GET /admin/reconciliation", "全部 code=0 且 0 差异",
            f"codes={codes} lens={lens}",
            [codes.count("0") == 5, lens.count(0) == 5],
            evidence={"codes": codes, "lens": lens})
        # 读取失败
        sql_exec("RENAME TABLE t_point_ledger TO t_point_ledger_qa_bak", DB_ISO)
        try:
            st4, js4 = http("GET", "/admin/reconciliation", token=adm, port=iso)
            rec("QA-TC14.4", "TC-14", "差异注入", "差异注入", "对账读取失败显式报错",
                "隔离库 t_point_ledger 改名", "GET /admin/reconciliation",
                "50001（不得伪装成无差异）", f"HTTP{st4} code={code_of((st4,js4))}",
                [code_of((st4, js4)) == 50001])
        finally:
            sql_exec("RENAME TABLE t_point_ledger_qa_bak TO t_point_ledger", DB_ISO)

    # ---- F. 权限 / 账户 ----
    def tc18_permission(self):
        st, js = http("GET", "/points/account")
        rec("QA-TC18.1", "TC-18", "权限", "越权", "无令牌访问被拒",
            "无 token", "GET /points/account", "40100", f"HTTP{st} code={code_of((st,js))}",
            [code_of((st, js)) == 40100])
        st2, js2 = http("GET", "/admin/products", token=self.tok["u1"])
        rec("QA-TC18.2", "TC-18", "权限", "越权", "普通用户访问管理端被拒",
            "U001 普通用户", "GET /admin/products", "40301", f"HTTP{st2} code={code_of((st2,js2))}",
            [code_of((st2, js2)) == 40301])
        st3, js3 = http("POST", "/admin/orders/X/cancel", {"reason": "x"}, token=self.tok["u1"])
        rec("QA-TC18.3", "TC-18", "权限", "越权", "普通用户取消订单被拒",
            "U001 普通用户", "POST /admin/orders/X/cancel", "40301", f"HTTP{st3} code={code_of((st3,js3))}",
            [code_of((st3, js3)) == 40301])

    def tc20_account(self):
        t = self.tok["u1"]
        st, js = http("GET", "/points/account", token=t)
        d = (js or {}).get("data") or {}
        bal = sql_int("SELECT a.balance FROM t_point_account a JOIN t_user u ON u.id=a.user_id WHERE u.user_id='U001'")
        led = sql_int("SELECT COALESCE(SUM(l.amount),0) FROM t_point_ledger l JOIN t_user u ON u.id=l.user_id WHERE u.user_id='U001'")
        trips = sql_int("SELECT COUNT(*) FROM t_trip t JOIN t_user u ON u.id=t.user_id WHERE u.user_id='U001'")
        rec("QA-TC20.1", "TC-20", "功能/等价类", "等价类", "账户余额=流水合计 行程数一致",
            "U001", "GET /points/account + DB 核对", "balance==ledgerSum, tripCount==trips",
            f"balance={d.get('balance')} ledgerSum={led} tripCount={d.get('tripCount')} trips={trips}",
            [code_of((st, js)) == 0, d.get("balance") == bal == led, d.get("tripCount") == trips])
        adm = self.tok["admin"]
        st2, js2 = http("GET", "/admin/dashboard", token=adm)
        d2 = (js2 or {}).get("data") or {}
        st3, js3 = http("GET", "/admin/users", token=adm)
        d3 = (js3 or {}).get("data") or {}
        rec("QA-TC20.2", "TC-20", "功能/等价类", "等价类", "管理端概览/用户列表可达",
            "admin", "GET /admin/dashboard + /admin/users", "均 code=0 且字段存在",
            f"dashboard.userCount={d2.get('userCount')} users.total={d3.get('total')}",
            [code_of((st2, js2)) == 0, code_of((st3, js3)) == 0,
             "userCount" in d2, d3.get("total") is not None])

    def tc17_rule_snapshot(self):
        t = self.tok["u1"]
        adm = self.tok["admin"]
        st, js = http("GET", "/trips/TR202611080001", token=t)
        d = (js or {}).get("data") or {}
        rec("QA-TC17.1", "TC-17", "功能/等价类", "等价类", "种子行程快照保持旧规则",
            "U001 种子行程", "GET /trips/TR202611080001", "ratio=10, ver=R-2026-11",
            f"ratio={d.get('pointsRatio')} ver={d.get('ruleVersion')}",
            [code_of((st, js)) == 0, float(d.get("pointsRatio") or 0) == 10.0,
             d.get("ruleVersion") == "R-2026-11"])
        # 追溯拒绝
        st2, js2 = http("POST", "/admin/rules", {"mode": "BUS", "baseFactor": 0.2,
                        "modeFactor": 0.05, "pointsRatio": 20,
                        "effectiveFrom": "2026-11-01T00:00:00",
                        "reason": "QA-TC17.2：验证规则禁止追溯生效"}, token=adm)
        rec("QA-TC17.2", "TC-17", "组件/基本路径", "基本路径", "规则禁止追溯生效",
            "admin", "POST /admin/rules effectiveFrom=昨天", "40909", f"HTTP{st2} code={code_of((st2,js2))}",
            [code_of((st2, js2)) == 40909])
        # 未来切换 + 旧行程快照不变
        # 取比 TC-24 已发布的未来规则更晚的起点，避免与前一用例创建的新开放区间重叠（40907）
        fut = now_local_str(1800, ms=False)
        st3, js3 = http("POST", "/admin/rules", {"mode": "BUS", "baseFactor": 0.2,
                        "modeFactor": 0.05, "pointsRatio": 20, "effectiveFrom": fut,
                        "reason": "QA-TC17.3：新增未来生效版本验证旧快照不变"}, token=adm)
        d3 = (js3 or {}).get("data") or {}
        st4, js4 = http("GET", "/trips/TR202611080001", token=t)
        d4 = (js4 or {}).get("data") or {}
        rec("QA-TC17.3", "TC-17", "功能/等价类", "等价类", "新规则不覆盖旧行程快照",
            "新增 BUS 规则 ratio20（未来生效）", "查旧行程快照", "旧快照仍 ratio10、ver=R-2026-11",
            f"新rule={d3.get('ruleId')} 旧快照ratio={d4.get('pointsRatio')}",
            [code_of((st3, js3)) == 0, float(d4.get("pointsRatio") or 0) == 10.0,
             d4.get("ruleVersion") == "R-2026-11"])

    def tc19_p1_not_implemented(self):
        # P1：个人资料修改、用户启停、运营统计 → 未实现
        t = self.tok["u1"]
        st, js = http("PATCH", "/auth/me", {"nickname": "x"}, token=t)
        st2, js2 = http("GET", "/admin/stats", token=self.tok["admin"])
        rec("QA-TC19.1", "TC-19", "未执行", "P1未实现", "P1 统计/资料修改未实现如实标注",
            "P1 需求", "PATCH /auth/me 与 GET /admin/stats", "未实现（40400），标注未执行",
            f"PATCH /auth/me HTTP{st}; GET /admin/stats HTTP{st2}",
            [code_of((st, js)) in (40400, 40401, 405), code_of((st2, js2)) == 40400], status="未执行")

    def tc18_p1_disabled(self):
        rec("QA-TC18.4", "TC-18", "未执行", "P1未实现", "P1 停用用户旧会话拒绝",
            "P1 需求（用户启停属 #17）", "停用后旧会话访问", "未实现，标未执行",
            "后端无停用接口（PATCH /admin/users 缺失）", [True], status="未执行")


# --------------------------------------------------------------------------- #
# 准备 / 启动 / 清理
# --------------------------------------------------------------------------- #
def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def prepare_db(db, schema_path, seed_path):
    raw_exec(f"DROP DATABASE IF EXISTS `{db}`")
    schema = re.sub(r"\bgts\b", db, read(schema_path))
    import_script(schema, db)
    seed = re.sub(r"\bUSE gts;", f"USE {db};", read(seed_path))
    import_script(seed, db)


def start_instance(port, db, props, logpath):
    env = os.environ.copy()
    env["GTS_DB_PASSWORD"] = DB_PASS
    url = (f"jdbc:mysql://{DB_HOST}:{DB_PORT}/{db}?useSSL=false&allowPublicKeyRetrieval=true"
           f"&serverTimezone=Asia/Shanghai&characterEncoding=utf8")
    args = [JAVA, "-jar", JAR, f"--server.port={port}", f"--spring.datasource.url={url}"] + props
    fh = open(logpath, "w", encoding="utf-8")
    p = subprocess.Popen(args, stdout=fh, stderr=subprocess.STDOUT, env=env)
    PROCS.append((port, p, fh))
    # 等待就绪
    for _ in range(120):
        try:
            st, js = http("POST", "/auth/login", {"account": U1[0], "password": U1[1]}, port=port, timeout=3)
            if st == 200 and (js or {}).get("code") == 0:
                log(f"instance {port} ready")
                return p
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError(f"instance {port} not ready")


def stop_all():
    for port, p, fh in PROCS:
        try:
            p.terminate()
        except Exception:
            pass
    for port, p, fh in PROCS:
        try:
            p.wait(timeout=15)
        except Exception:
            p.kill()
        fh.close()


def _git_sha_from_files():
    """不依赖 git 可执行文件，直接读 .git/HEAD（支持 worktree 的 packed-refs 简写）。"""
    try:
        git_dir = os.path.join(REPO, ".git")
        if os.path.isfile(git_dir):
            with open(git_dir, encoding="utf-8") as f:
                git_dir = f.read().strip().replace("gitdir: ", "")
                if not os.path.isabs(git_dir):
                    git_dir = os.path.join(REPO, git_dir)
        with open(os.path.join(git_dir, "HEAD"), encoding="utf-8") as f:
            head = f.read().strip()
        if head.startswith("ref: "):
            ref = head[5:]
            ref_path = os.path.join(git_dir, *ref.split("/"))
            if os.path.isfile(ref_path):
                with open(ref_path, encoding="utf-8") as f:
                    return f.read().strip()
            packed = os.path.join(git_dir, "packed-refs")
            if os.path.isfile(packed):
                with open(packed, encoding="utf-8") as f:
                    for line in f:
                        parts = line.split()
                        if len(parts) == 2 and parts[1] == ref:
                            return parts[0]
            return None
        return head
    except Exception:
        return None


def env_info():
    git_sha = None
    try:
        rc, out, _ = run([GIT, "-C", REPO, "rev-parse", "HEAD"])
        git_sha = out.strip() if rc == 0 else None
    except Exception:
        pass
    if not git_sha:
        git_sha = _git_sha_from_files()
    # 快照目录不是 git 仓库时 git_sha 会是 None；允许用环境变量显式声明被测版本，
    # 再配一个按文件内容算出的补丁指纹，评审就能把归档对到具体代码。
    patch_sha = _patch_sha256()
    source_sha = os.environ.get("GTS_SOURCE_SHA") or git_sha or f"patch-{patch_sha[:12]}"
    source_ref = os.environ.get("GTS_SOURCE_REF")
    source_base = os.environ.get("GTS_SOURCE_BASE")
    rc, jv_out, jv_err = run([JAVA, "-version"])
    mysql_ver = raw_exec("SELECT VERSION()").strip()
    return {
        "os": platform.platform(),
        "machine": platform.node(),
        "python": platform.python_version(),
        "java": (jv_err or jv_out or "").splitlines()[0] if (jv_err or jv_out) else None,
        "mysql": mysql_ver,
        "git_sha": git_sha,
        "source": {
            "sha": source_sha,
            "ref": source_ref,
            "base": source_base,
            "patch_sha256": patch_sha,
        },
        "repo": REPO,
        "tools": {"mysql": MYSQL, "java": JAVA, "git": GIT},
        "jar_sha256": _file_sha256(JAR) if os.path.isfile(JAR) else None,
        "run_at": datetime.now().isoformat(timespec="seconds"),
        "dbs": {"main": DB_MAIN, "iso": DB_ISO},
        "ports": {"main": PORT_MAIN, "fail_trip": PORT_FAIL_TRIP,
                  "fail_redeem": PORT_FAIL_REDEEM, "iso": PORT_ISO},
    }


def _patch_sha256():
    """被测补丁指纹：本 PR 改动文件按 路径+内容 排序后取 SHA256。

    快照目录不是 git 仓库时 git_sha 为 None，光靠 jar 的 sha256 也不方便对照源码；
    这个指纹 + base 提交 + jar_sha256 足以复现"这组日志跑的是哪份代码"。
    """
    import hashlib
    files = [
        "gts-backend/src/main/java/com/gts/common/Api.java",
        "gts-backend/src/main/java/com/gts/trip/TripRepository.java",
        "gts-backend/src/main/java/com/gts/trip/TripService.java",
        "gts-backend/scripts/qa/independent_qa.py",
    ]
    h = hashlib.sha256()
    for rel in sorted(files):
        path = os.path.join(REPO, rel)
        if not os.path.isfile(path):
            continue
        h.update(rel.encode("utf-8"))
        with open(path, "rb") as f:
            h.update(hashlib.sha256(f.read()).digest())
    return h.hexdigest()


def _file_sha256(path):
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--skip-prepare", action="store_true")
    ap.add_argument("--skip-tests", action="store_true")
    ap.add_argument("--out", default=os.path.join(WORK, "qa-run.json"))
    args = ap.parse_args()

    if not DB_PASS:
        print("ERROR: 未设置 GTS_DB_PASSWORD（MySQL 口令）。示例：\n"
              "  PowerShell: $env:GTS_DB_PASSWORD=\"你的口令\"\n"
              "  bash:       export GTS_DB_PASSWORD='你的口令'", file=sys.stderr)
        return 2
    missing = []
    if not MYSQL:
        missing.append('  $env:GTS_MYSQL="<mysql 客户端路径>"     # 不在 PATH 时必设，例如 "C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe"')
    if not JAVA:
        missing.append('  $env:JAVA_HOME="<JDK 21+ 目录>"          # 或把 java 放进 PATH')
    if missing:
        print("ERROR: 未找到必需工具（mysql / java）。请设置后重试：\n" + "\n".join(missing),
              file=sys.stderr)
        return 2
    if not os.path.isfile(JAR):
        print(f"ERROR: 找不到后端 jar：{JAR}\n"
              f"请先构建：cd gts-backend && mvn -DskipTests package", file=sys.stderr)
        return 2

    os.makedirs(WORK, exist_ok=True)
    schema_path = os.path.join(REPO, "db", "schema.sql")
    seed_path = os.path.join(REPO, "db", "seed.sql")

    if not args.skip_prepare:
        log("准备数据库与实例…")
        prepare_db(DB_MAIN, schema_path, seed_path)
        prepare_db(DB_ISO, schema_path, seed_path)
        start_instance(PORT_MAIN, DB_MAIN, [], os.path.join(WORK, "backend-main.log"))
        start_instance(PORT_FAIL_TRIP, DB_MAIN, ["--gts.test.fail-after-trip=true"],
                       os.path.join(WORK, "backend-fail-trip.log"))
        start_instance(PORT_FAIL_REDEEM, DB_MAIN, ["--gts.test.fail-after-redeem-spend=true"],
                       os.path.join(WORK, "backend-fail-redeem.log"))
        start_instance(PORT_ISO, DB_ISO, [], os.path.join(WORK, "backend-iso.log"))

    if not args.skip_tests:
        log("执行用例…")
        h = Harness()
        for name in ["tc01_accounting", "tc02_zero_points", "tc03_factor_above_base",
                     "tc04_invalid_params", "tc05_rule_boundary", "tc06_no_rule",
                     "tc07_idempotency", "tc31_antifarm", "tc08_isolation", "tc09_redeem", "tc10_no_partial",
                     "tc11_redeem_idempotency", "tc21_patch_decimal", "tc22_post_decimal", "tc23_quantity_decimal", "tc24_rule_reason", "tc15_cancel", "tc16_state_machine",
                     "tc12_stock_race", "tc12_balance_race", "tc12_idem_race",
                     "tc12_cancel_race", "tc12_fulfill_cancel_race",
                     "tc13_fault_trip", "tc13_fault_redeem", "tc14_reconcile",
                     "tc18_permission", "tc20_account", "tc17_rule_snapshot",
                     "tc19_p1_not_implemented", "tc18_p1_disabled"]:
            try:
                getattr(h, name)()
            except Exception as e:  # noqa: BLE001
                import traceback
                RESULTS.append({
                    "id": name, "tc": "-", "group": "执行异常", "method": "-",
                    "path_id": "", "title": f"用例方法 {name} 抛出异常",
                    "precondition": "", "input": "", "expected": "", "actual": repr(e),
                    "verdict": "FAIL", "evidence": {"traceback": traceback.format_exc()},
                })
                log(f"  [FAIL-EXC] {name}: {e!r}")

    payload = {"environment": env_info(), "cases": RESULTS}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    passed = sum(1 for r in RESULTS if r["verdict"] == "PASS")
    failed = sum(1 for r in RESULTS if r["verdict"] == "FAIL")
    skipped = sum(1 for r in RESULTS if r["verdict"] == "未执行")
    log(f"完成：PASS={passed} FAIL={failed} 未执行={skipped} 总计={len(RESULTS)}")
    log(f"证据写入 {args.out}")
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    finally:
        stop_all()
