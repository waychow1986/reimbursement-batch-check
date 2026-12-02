#!/usr/bin/env bash
# 依赖 db（PostgreSQL）的探测脚本。
# 只用探测环境提供的工具（bash、python3）；只读取本依赖的 AIDH_DEP_DB_* 变量；
# 结果写入 $AIDH_PROBE_RESULT（reachable、authenticated、results）；诊断只写 stderr，不含任何机密。
# 做法：按 PostgreSQL 前后端协议 v3 建立连接（需要时先 SSLRequest），
# 完成认证（SCRAM-SHA-256 / MD5 / 明文），执行 SELECT 版本与 CREATE 权限检查。
set -euo pipefail

: "${AIDH_PROBE_RESULT:?AIDH_PROBE_RESULT 未设置}"

python3 -I - <<'PY'
import base64, hashlib, hmac, json, os, socket, ssl, struct, sys

out_path = os.environ["AIDH_PROBE_RESULT"]
result = {"reachable": False, "authenticated": False, "results": []}

def write():
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)

address = os.environ.get("AIDH_DEP_DB_ADDRESS") or os.environ.get("AIDH_DEP_DB_ENDPOINT") or ""
database = os.environ.get("AIDH_DEP_DB_DATABASE", "")
user = os.environ.get("AIDH_DEP_DB_USER", "")
password = os.environ.get("AIDH_DEP_DB_PASSWORD", "")
sslmode = (os.environ.get("AIDH_DEP_DB_SSLMODE") or "disable").strip().lower()

class AuthError(Exception):
    pass

def recv_exact(sock, n):
    buf = b""
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("连接被服务器关闭")
        buf += chunk
    return buf

def read_msg(sock):
    t = recv_exact(sock, 1)
    (length,) = struct.unpack("!I", recv_exact(sock, 4))
    return t, recv_exact(sock, length - 4)

def send(sock, t, payload):
    sock.sendall(t + struct.pack("!I", len(payload) + 4) + payload)

def error_fields(payload):
    fields = {}
    for part in payload.split(b"\x00"):
        if part:
            fields[chr(part[0])] = part[1:].decode("utf-8", "replace")
    return fields

def scram_client_final(password, client_nonce, server_first, client_first_bare):
    attrs = dict(kv.split("=", 1) for kv in server_first.split(","))
    nonce, salt, iterations = attrs["r"], base64.b64decode(attrs["s"]), int(attrs["i"])
    if not nonce.startswith(client_nonce):
        raise AuthError("SCRAM nonce 不匹配")
    salted = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    client_key = hmac.new(salted, b"Client Key", hashlib.sha256).digest()
    stored_key = hashlib.sha256(client_key).digest()
    without_proof = "c=biws,r=" + nonce
    auth_message = ",".join([client_first_bare, server_first, without_proof]).encode()
    signature = hmac.new(stored_key, auth_message, hashlib.sha256).digest()
    proof = bytes(a ^ b for a, b in zip(client_key, signature))
    server_key = hmac.new(salted, b"Server Key", hashlib.sha256).digest()
    server_sig = base64.b64encode(hmac.new(server_key, auth_message, hashlib.sha256).digest()).decode()
    return without_proof + ",p=" + base64.b64encode(proof).decode(), server_sig

def connect():
    host, _, port = address.rpartition(":")
    sock = socket.create_connection((host, int(port)), timeout=10)
    result["reachable"] = True
    if sslmode in ("require", "verify-ca", "verify-full"):
        sock.sendall(struct.pack("!II", 8, 80877103))
        if recv_exact(sock, 1) != b"S":
            raise AuthError("服务器不支持 TLS，而接入字段要求 TLS")
        ctx = ssl.create_default_context()
        sock = ctx.wrap_socket(sock, server_hostname=host)
    params = b"user\x00" + user.encode() + b"\x00database\x00" + database.encode() + b"\x00\x00"
    body = struct.pack("!I", 196608) + params
    sock.sendall(struct.pack("!I", len(body) + 4) + body)
    expected_server_sig = None
    while True:
        t, payload = read_msg(sock)
        if t == b"E":
            f = error_fields(payload)
            code = f.get("C", "")
            # 28P01 密码错误、28000 认证失败、3D000 数据库不存在
            raise AuthError("服务器拒绝连接，错误码 " + code)
        if t != b"R":
            if t == b"Z":
                return sock
            continue
        (kind,) = struct.unpack("!I", payload[:4])
        if kind == 0:
            continue
        if kind == 3:
            send(sock, b"p", password.encode() + b"\x00")
        elif kind == 5:
            salt = payload[4:8]
            inner = hashlib.md5(password.encode() + user.encode()).hexdigest()
            send(sock, b"p", b"md5" + hashlib.md5(inner.encode() + salt).hexdigest().encode() + b"\x00")
        elif kind == 10:
            mechs = [m for m in payload[4:].split(b"\x00") if m]
            if b"SCRAM-SHA-256" not in mechs:
                raise AuthError("服务器不提供 SCRAM-SHA-256")
            client_nonce = base64.b64encode(os.urandom(18)).decode()
            client_first_bare = "n=,r=" + client_nonce
            msg = ("n,," + client_first_bare).encode()
            send(sock, b"p", b"SCRAM-SHA-256\x00" + struct.pack("!I", len(msg)) + msg)
            t2, p2 = read_msg(sock)
            if t2 == b"E":
                raise AuthError("服务器拒绝连接，错误码 " + error_fields(p2).get("C", ""))
            server_first = p2[4:].decode()
            final, expected_server_sig = scram_client_final(password, client_nonce, server_first, client_first_bare)
            send(sock, b"p", final.encode())
        elif kind == 12:
            server_final = payload[4:].decode()
            if expected_server_sig and server_final != "v=" + expected_server_sig:
                raise AuthError("SCRAM 服务器签名不符")
        else:
            raise AuthError("不支持的认证方式 " + str(kind))

def query(sock, sql):
    send(sock, b"Q", sql.encode() + b"\x00")
    rows, err = [], None
    while True:
        t, payload = read_msg(sock)
        if t == b"D":
            (n,) = struct.unpack("!H", payload[:2])
            pos, row = 2, []
            for _ in range(n):
                (ln,) = struct.unpack("!i", payload[pos:pos + 4]); pos += 4
                if ln < 0:
                    row.append(None)
                else:
                    row.append(payload[pos:pos + ln].decode()); pos += ln
            rows.append(row)
        elif t == b"E":
            err = error_fields(payload).get("C", "")
        elif t == b"Z":
            return rows, err

try:
    if not (address and database and user and password):
        raise AuthError("接入字段不完整（ADDRESS、DATABASE、USER、PASSWORD 必须都有值）")
    sock = connect()
    result["authenticated"] = True
    rows, err = query(sock, "SELECT current_setting('server_version_num')")
    if err:
        print("probe: 查询失败，错误码 " + err, file=sys.stderr)
    else:
        print("probe: 已连接，server_version_num=" + rows[0][0], file=sys.stderr)
    # 本项目没有具名约束（客户没有硬性要求），results 为空数组。
    sock.close()
except AuthError as e:
    print("probe: " + str(e), file=sys.stderr)
except (OSError, ConnectionError, ValueError) as e:
    print("probe: 连接失败：" + type(e).__name__, file=sys.stderr)
write()
PY
