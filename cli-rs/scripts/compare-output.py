"""Compare the installed Node and release Rust CLIs on the same broker and inputs."""
import contextlib
import difflib
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import signal
import socket
import socketserver
import ssl
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
from concurrent.futures import ThreadPoolExecutor

TOOL_HOME = os.environ["HOME"]
NODE = [os.environ.get("NODE", "node"), "scripts/node-mqttx.js"]
RUST = ["./target/release/mqttx"]
EDITIONS = [NODE, RUST]
HOST = "127.0.0.1"
BROKER = ["-h", HOST, "-p", sys.argv[1] if len(sys.argv) > 1 else "11883"]
PREFIX = f"cli-rs/compare/{os.getpid()}"
passed = failed = 0


def require_node_version():
    package = json.loads(Path("../cli/package.json").read_text(encoding="utf-8"))
    major = package["engines"]["node"].split(".", 1)[0]
    try:
        version = subprocess.check_output([NODE[0], "--version"], text=True, stderr=subprocess.DEVNULL).strip()
    except (OSError, subprocess.CalledProcessError):
        version = "unavailable"
    if version.split(".", 1)[0] != f"v{major}":
        sys.exit(f"Output comparison requires Node {major} (found {version}). Run with NODE=/path/to/node{major}")


def normalized(data):
    data = re.sub(rb"(received_at: )\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", rb"\1<time>", data)
    return re.sub(rb'(default:\s+")mqttx_[0-9a-f]{8}(?=")', rb"\1mqttx_<id>", data)


def code(status):
    return 128 - status if status < 0 else status


def run(edition, args, stdin=b"", timeout=8):
    p = subprocess.run(edition + args, input=stdin, capture_output=True, timeout=timeout)
    return code(p.returncode), p.stdout, p.stderr


def check(pair, status, marker=b""):
    node, rust = pair
    for label, result in zip(["Node", "Rust"], pair):
        if result[0] != status or marker not in result[1] + result[2]:
            raise ValueError(f"{label} returned {result[0]}, expected {status} and {marker!r}. "
                             f"Output: {(result[1] + result[2])[:1200]!r}")
    for channel, left, right in zip(["stdout", "stderr"], node[1:], rust[1:]):
        a, b = normalized(left), normalized(right)
        if a != b:
            diff = difflib.diff_bytes(difflib.unified_diff, a.splitlines(True), b.splitlines(True), b"Node", b"Rust")
            raise ValueError(f"{channel} differs\n" + b"".join(diff)[:3500].decode(errors="backslashreplace"))


def case(name, action, *args):
    global passed, failed
    try:
        action(*args)
    except Exception as e:
        failed += 1
        print(f"FAIL  {name}  {e}", flush=True)
    else:
        passed += 1
        print(f"PASS  {name}", flush=True)


def compare(args, status=0, marker=b"", stdin=b"", timeout=8):
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda ed: run(ed, args, stdin, timeout), EDITIONS))
    check(results, status, marker)


def tty_help(edition, args, width):
    master, slave = pty.openpty()
    try:
        attrs = termios.tcgetattr(slave)
        attrs[1] &= ~termios.OPOST  # Observe the bytes written to the TTY.
        termios.tcsetattr(slave, termios.TCSANOW, attrs)
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 32, width, 0, 0))
        with tempfile.TemporaryFile() as err:
            proc = subprocess.Popen(edition + args, stdout=slave, stderr=err, stdin=subprocess.DEVNULL)
            os.close(slave)
            slave = None
            output = bytearray()
            try:
                while True:
                    chunk = os.read(master, 16384)
                    if not chunk:
                        break
                    output.extend(chunk)
            except OSError as e:
                if e.errno != errno.EIO:
                    raise
            err.seek(0)
            return code(proc.wait(timeout=5)), bytes(output), err.read()
    finally:
        os.close(master)
        if slave is not None:
            os.close(slave)


def help_case(path, supported, width):
    args = [*path.split(), "--help"]
    node, rust = [(tty_help(ed, args, width) if width else run(ed, args)) for ed in EDITIONS]
    # Drop whole rows *after* Commander renders them, retaining its original padding and wrapping.
    rows, skip, section = [], False, b""
    allowed = {s["long"].encode() for s in supported.get(path, [])} | {b"--help", b"--version"}
    for line in node[1].splitlines(keepends=True):
        if not line.startswith(b" "):
            section, skip = line.strip(), False
        elif re.match(rb"^  \S", line):
            term = re.split(rb"  +", line[2:].rstrip(), maxsplit=1)[0]
            if section == b"Options:":
                skip = not any(flag in allowed for flag in re.findall(rb"--[\w-]+", term))
            elif section == b"Commands:":
                skip = term.split()[0] not in {b"conn", b"pub", b"sub", b"bench", b"help"}
        if not skip:
            rows.append(line)
    check([(node[0], b"".join(rows), node[2]), rust], 0, b"Usage: mqttx")


@contextlib.contextmanager
def watching(edition, args):
    # Keep each channel independent. pread does not move the child's write position.
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        p = subprocess.Popen(edition + args, stdout=out, stderr=err, stdin=subprocess.DEVNULL)

        def read():
            return [os.pread(f.fileno(), os.fstat(f.fileno()).st_size, 0) for f in (out, err)]

        def until(predicate):
            deadline = time.monotonic() + 7
            while time.monotonic() < deadline:
                stdout, stderr = read()
                if predicate(stdout, stderr):
                    return
                if p.poll() is not None:
                    break
                time.sleep(.01)
            raise ValueError(f"{edition[0]} did not produce expected output: {read()[1][:600]!r}")

        def interrupt():
            p.send_signal(signal.SIGINT)
            return (code(p.wait(timeout=5)), *read())

        try:
            yield until, interrupt
        finally:
            if p.poll() is None:
                p.kill()
                p.wait()


def published_bodies(label, args, data, messages):
    topic = f"{PREFIX}/body/{label}"
    observed = []
    for ed in EDITIONS:
        with watching(NODE, ["sub", *BROKER, "-t", topic, "-f", "hex"]) as (until, stop):
            until(lambda out, err: f"✔ Subscribed to {topic}\n".encode() in err)
            result = run(ed, ["pub", *BROKER, "-t", topic, *args], data)
            if result[0]:
                raise ValueError(result)
            until(lambda out, err: out.endswith(b"\n\n") and out.count(b"received_at: ") == messages)
            observed.append(stop())
    check(observed, 130, topic.encode())


def conn_sigint():
    results = []
    for ed in EDITIONS:
        with watching(ed, ["conn", *BROKER]) as (until, interrupt):
            until(lambda out, err: b"Press Ctrl+C" in out and "✔ Connected".encode() in err)
            results.append(interrupt())
    check(results, 130, b"Press Ctrl+C")


def publish(topic, args):
    result = run(NODE, ["pub", *BROKER, "-t", topic, *args])
    if result[0] or b"Message published" not in result[2]:
        raise ValueError(f"publisher failed: {result}")


def subscription(name, sub_args, pub_args):
    topic = PREFIX + "/" + name
    clean = "clean" in sub_args
    retained = clean or "-r" in pub_args
    try:
        if retained:
            publish(topic, [*pub_args, "-r"] if "-r" not in pub_args else pub_args)
        with contextlib.ExitStack() as stack:
            subs = [stack.enter_context(watching(ed, ["sub", *BROKER, "-t", topic, *sub_args])) for ed in EDITIONS]
            if not retained:
                for until, _ in subs:
                    until(lambda out, err: f"✔ Subscribed to {topic}\n".encode() in err)
                publish(topic, pub_args)
            for until, _ in subs:
                until(lambda out, err: out.endswith(b"\n}\n" if clean else b"\n\n"))
            check([interrupt() for _, interrupt in subs], 130, topic.encode())
    finally:
        if retained:
            publish(topic, ["-r", "-m", ""])


def alias_reuse(qos):
    # EMQX sends the full topic on the first PUBLISH and only an alias on the second.
    topic = f"{PREFIX}/alias-{qos}"
    args = ["sub", *BROKER, "-t", topic, "-q", qos, "--topic-alias-maximum", "10", "-v"]
    with contextlib.ExitStack() as stack:
        subs = [stack.enter_context(watching(ed, args)) for ed in EDITIONS]
        for until, _ in subs:
            until(lambda out, err: f"✔ Subscribed to {topic}\n".encode() in err)
        for body in ["first", "second"]:
            publish(topic, ["-q", qos, "-m", body])
            for until, _ in subs:
                until(lambda out, err: out.endswith(f"\n{body}\n\n".encode()))
        check([interrupt() for _, interrupt in subs], 130, b"topicAlias:")


def multiple_identifiers():
    # EMQX delivers overlapping filters separately. This peer puts two legal IDs on one PUBLISH.
    def send(sock):
        with sock.makefile("rb") as stream:
            assert mqtt_frame(stream)[0] == 1
            sock.sendall(bytes([0x20, 3, 0, 0, 0]))
            kind, body = mqtt_frame(stream)
            assert kind == 8
            sock.sendall(bytes([0x90, 4]) + body[:2] + bytes([0, 0]))
            props = bytes([0x0b, 1, 0x0b, 0x80, 1])  # Subscription identifiers 1 and 128.
            packet = b"\0\x01t" + bytes([len(props)]) + props + b"data"
            sock.sendall(bytes([0x30, len(packet)]) + packet)
            stream.read(1)

    with fixture(send) as addr:
        results = []
        for ed in EDITIONS:
            with watching(ed, ["sub", *addr, "-t", "t", "-v"]) as (until, interrupt):
                until(lambda out, err: out.endswith(b"\ndata\n\n"))
                results.append(interrupt())
        check(results, 130, b"subscriptionIdentifier: [")


@contextlib.contextmanager
def fixture(handle):
    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = True

    class Handler(socketserver.BaseRequestHandler):
        def handle(self):
            self.request.settimeout(35)
            handle(self.request)

    with Server((HOST, 0), Handler) as server:
        worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .025})
        worker.start()
        try:
            yield ["-h", HOST, "-p", str(server.server_address[1])]
        finally:
            server.shutdown()
            worker.join()


def mqtt_frame(stream):
    first = stream.read(1)
    size = shift = 0
    while first:
        digit = stream.read(1)[0]
        size += (digit & 127) << shift
        if digit < 128:
            return first[0] >> 4, stream.read(size)
        shift += 7
    raise EOFError("peer closed before MQTT frame")


def mqtt_peer(mode, reason=0, v311=False):
    def handle(sock):
        with sock.makefile("rb") as stream:
            assert mqtt_frame(stream)[0] == 1
            if mode == "reset":
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            elif mode == "timeout":
                stream.read(1)  # Client's own CONNACK timer closes this socket.
            elif mode == "connack":
                sock.sendall(bytes([0x20, 2, 0, reason]) if v311 else bytes([0x20, 3, 0, reason, 0]))
            elif mode == "disconnect":
                sock.sendall(bytes([0x20, 3, 0, 0, 0, 0xe0, 2, reason, 0]))
            elif mode in ("puback", "pubrec", "pubcomp"):
                sock.sendall(bytes([0x20, 3, 0, 0, 0]))
                kind, body = mqtt_frame(stream)
                assert kind == 3
                start = 2 + int.from_bytes(body[:2], "big")
                packet_id = body[start:start + 2]
                if mode == "pubcomp":
                    sock.sendall(b"\x50\x02" + packet_id)
                    rel, body = mqtt_frame(stream)
                    assert rel == 6 and body[:2] == packet_id
                opcode = {"puback": 0x40, "pubrec": 0x50, "pubcomp": 0x70}[mode]
                sock.sendall(bytes([opcode, 4]) + packet_id + bytes([reason, 0]))
                stream.read(1)
            elif mode == "suback":
                sock.sendall(bytes([0x20, 3, 0, 0, 0]))
                kind, body = mqtt_frame(stream)
                assert kind == 8
                sock.sendall(bytes([0x90, 4]) + body[:2] + bytes([0, reason]))
                stream.read(1)
            # "close" sends FIN after CONNECT.
    return handle


def tls_case(directory):
    cert, key = [str(Path(directory) / name) for name in ("cert.pem", "key.pem")]
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=fixture.invalid", "-addext", "basicConstraints=CA:FALSE", "-addext", "subjectAltName=DNS:fixture.invalid",
                    "-keyout", key, "-out", cert], capture_output=True, check=True)
    def check_cert(label, served, args, marker):
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(served, key)

        def handshake(sock):
            try:
                with tls.wrap_socket(sock, server_side=True) as stream:
                    stream.recv(1)
            except (ssl.SSLError, ConnectionResetError):
                pass  # The peer is expected to reject this certificate.

        with fixture(handshake) as addr:
            case(label, compare, ["conn", *addr, "-l", "mqtts", *args], 0, marker)

    check_cert("TLS self-signed certificate", cert, [], b"self-signed certificate")
    check_cert("TLS certificate hostname", cert, ["--ca", cert], b"IP")

    # openssl ca supports explicit validity dates on OpenSSL 1.1 and later.
    work = Path(directory)
    ca, ca_key, csr = [str(work / name) for name in ("ca.pem", "ca.key", "leaf.csr")]

    def openssl(*args):
        subprocess.run(["openssl", *args], cwd=work, capture_output=True, check=True)

    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", "/CN=MQTTX comparison CA", "-addext", "basicConstraints=critical,CA:TRUE",
            "-keyout", ca_key, "-out", ca)
    openssl("req", "-new", "-key", key, "-subj", "/CN=fixture.invalid", "-out", csr)
    (work / "serial").write_text("01\n")
    (work / "index").touch()
    (work / "ca.conf").write_text(
        "[ca]\ndefault_ca = fixture\n[fixture]\nnew_certs_dir = .\ndatabase = index\nserial = serial\n"
        "default_md = sha256\npolicy = subject\nunique_subject = no\nx509_extensions = leaf\n"
        "[subject]\ncommonName = supplied\n[leaf]\nbasicConstraints = CA:FALSE\nsubjectAltName = IP:127.0.0.1\n"
    )
    def sign(name, *validity):
        path = str(work / name)
        openssl("ca", "-batch", "-notext", "-config", "ca.conf", "-cert", ca, "-keyfile", ca_key,
                "-in", csr, "-out", path, *validity)
        return path

    leaf = sign("leaf.pem", "-days", "1")
    check_cert("TLS missing issuer", leaf, [], b"unable to verify the first certificate")
    chain = work / "chain.pem"
    chain.write_bytes(Path(leaf).read_bytes() + Path(ca).read_bytes())
    check_cert("TLS self-signed root in chain", chain, [], b"self-signed certificate in certificate chain")
    expired = sign("expired.pem", "-startdate", "010101000000Z", "-enddate", "020101000000Z")
    check_cert("TLS expired certificate", expired, ["--ca", ca], b"certificate has expired")
    future = sign("future.pem", "-startdate", "20800101000000Z", "-enddate", "20810101000000Z")
    check_cert("TLS future certificate", future, ["--ca", ca], b"certificate is not yet valid")


def tls_connect_timeout():
    # A loopback TCP connection cannot reliably time out during the connect syscall.
    # Compare the platform's libuv error against the same IO error in the Rust mapper.
    expr = ('require("internal/errors").exceptionWithHostPort('
            'process.binding("uv").UV_ETIMEDOUT, "connect", "127.0.0.1", 1).toString()')
    expected = subprocess.check_output([NODE[0], "--expose-internals", "-p", expr], text=True).strip()
    env = dict(os.environ, HOME=TOOL_HOME, MQTTX_TEST_TLS_TIMEOUT=expected)
    result = subprocess.run(["cargo", "test", "--release", "connection_error::tests::tls_connect_timeout",
                             "--", "--exact"], env=env, capture_output=True, timeout=120)
    if result.returncode or b"1 passed" not in result.stdout:
        raise ValueError((result.stdout + result.stderr).decode(errors="replace"))


def node_exception(args, marker, flags, value):
    node, rust = [run(ed, args) for ed in EDITIONS]
    if node[0] != 1 or marker not in node[2]:
        raise ValueError(f"Node exception changed: {node}")
    expected = f"error: option '{flags}' argument '{value}' is invalid.\n".encode()
    check([(1, b"", expected), rust], 1)


def node_only(args, path, what):
    expected = (f"error: {what} is only available in the Node edition of MQTTX CLI.\n"
                f"Run it with: npx mqttx-cli {path} ...  (or install with: npm install -g mqttx-cli)\n")
    check([(2, b"", expected.encode()), run(RUST, args)], 2)


def main(directory):
    supported = json.loads(run(RUST, ["__spec"])[1])
    for cmd in ["", "conn", "pub", "sub", "bench", "bench conn", "bench pub", "bench sub"]:
        for width in [0, 112]:
            case(f"{cmd or 'root'} help ({width or 'pipe'})", help_case, cmd, supported, width)
    for flag in ["-v", "--version"]:
        case(flag, compare, [flag], 0, b"https://mqttx.app/changelogs/v")
    validators = [
        ("missing pub topic", ["pub", *BROKER]), ("missing sub topic", ["sub", *BROKER]),
        ("unknown option", ["pub", *BROKER, "--nope"]), ("unknown command", ["not-a-command"]),
        ("unknown bench command", ["bench", "not-a-command"]),
        ("command after option terminator", ["--", "pub", "-t", "a"]),
        ("unknown command suggestion", ["con"]), ("unknown option suggestion", ["pub", *BROKER, "--topc"]),
        ("short option with value", ["pub", *BROKER, "-tcompare", "-q3"]),
        ("validator before help", ["pub", *BROKER, "--help", "-q", "3"]),
        ("option needs value", ["pub", *BROKER, "-t"]), ("wildcard hash", ["pub", *BROKER, "-t", "a/#"]),
        ("wildcard plus", ["bench", "pub", *BROKER, "-t", "a/+"]),
        ("MQTT version", ["conn", *BROKER, "-V", "4"]), ("protocol", ["conn", *BROKER, "-l", "quic"]),
        ("pub QoS", ["pub", *BROKER, "-t", "a", "-q", "3"]),
        ("sub QoS", ["sub", *BROKER, "-t", "a", "-q", "0", "4"]),
        ("will QoS", ["conn", *BROKER, "-Wq", "bad"]), ("number", ["conn", *BROKER, "-k", "abc"]),
        ("user property", ["pub", *BROKER, "-up", "key:value"]),
        ("connect property", ["sub", *BROKER, "-Cup", "key: "]),
        ("will property", ["conn", *BROKER, "-Wup", ": value"]),
        ("variadic boolean", ["sub", *BROKER, "-nl", "maybe"]),
        ("retain handling", ["sub", *BROKER, "-rh", "5"]),
        ("format", ["pub", *BROKER, "-f", "xml"]),
        ("output mode", ["sub", *BROKER, "--output-mode", "other"]),
        ("client count", ["bench", "conn", *BROKER, "-c", "0"]),
        ("client count fractional", ["bench", "conn", *BROKER, "-c", "1.5"]),
        ("max inflight", ["bench", "pub", *BROKER, "--max-inflight", "65536"]),
        ("payload size syntax", ["pub", *BROKER, "-t", "a", "-S", "1e3"]),
        ("payload size limit", ["pub", *BROKER, "-t", "a", "-S", "1G"]),
    ]
    for name, args in validators:
        case(name, compare, args, 1)
    for value in ["-1", "1.5", "65536"]:
        case(f"invalid port {value} (Node exception)", node_exception,
             ["pub", "-t", "a", "-h", HOST, "-p", value], b"ERR_SOCKET_BAD_PORT", "-p, --port <PORT>", value)
    for flag in ["--ca", "--key", "--cert"]:
        filename = str(Path(directory) / "missing.pem")
        case(f"missing {flag} file (Node exception)", node_exception,
             ["pub", *BROKER, "-t", "a", flag, filename], b"ENOENT", flag + " <PATH>", filename)
    case("Node-only option", node_only, ["pub", *BROKER, "-t", "a", "--protobuf-path", "test.proto"],
         "pub", "`--protobuf-path` for `mqttx pub`")
    case("Node-only command", node_only, ["simulate"], "simulate", "`mqttx simulate`")
    case("Node-only MQTT 3.1", node_only, ["conn", *BROKER, "-V", "3.1"], "conn", "MQTT 3.1")
    for protocol in ["ws", "wss"]:
        case(f"Node-only protocol {protocol}", node_only, ["conn", *BROKER, "-l", protocol],
             "conn", f"`--protocol {protocol}`")
    for flag, value in [("--ws-headers", "A: B"), ("-wh", "A: B"), ("--path", "/mqtt")]:
        long = "--ws-headers" if flag == "-wh" else flag
        case(f"Node-only option {flag}", node_only, ["conn", *BROKER, flag, value],
             "conn", f"`{long}` for `mqttx conn`")
    config = Path(directory) / ".mqttx-cli" / "config"
    config.parent.mkdir(exist_ok=True)
    for protocol in ["ws", "wss"]:
        config.write_text(f"[mqtt]\nprotocol = {protocol}\n")
        case(f"Node-only configured {protocol}", node_only, ["bench", "conn", *BROKER],
             "bench conn", f"`--protocol {protocol}`")
    case("CLI protocol overrides configured wss", compare,
         ["pub", *BROKER, "-l", "mqtt", "-t", PREFIX + "/override", "-q", "1"], 0, b"Message published")
    config.unlink()
    case("large retry limit", compare, ["pub", *BROKER, "-t", PREFIX + "/limit",
                                      "--maximum-reconnect-times", "4294967296"], 0, b"Message published")
    with fixture(mqtt_peer("close")) as addr:
        case("fractional retry limit", compare, ["conn", *addr, "-rp", "10", "--maximum-reconnect-times", "1.5"],
             0, b"Reconnecting...[1/1.5]")
    for cmd in ["conn", "pub", "sub"]:
        args = [cmd] + (["-t", "a"] if cmd != "conn" else [])
        status = 1 if cmd == "pub" else 0
        for extra in [[], ["--maximum-reconnect-times", "0"]]:
            case(f"{cmd} refused ({'zero' if extra else 'default'} retries)", compare,
                 args + ["-h", HOST, "-p", "1", *extra], status, b"ECONNREFUSED")
        case(f"{cmd} unknown host", compare, args + ["-h", "no.such.host.invalid", "-p", BROKER[-1]],
             status, b"ENOTFOUND")
    for cmd in ["conn", "pub", "sub"]:
        args = ["bench", cmd, "-h", HOST, "-p", "1", "-c", "1", "-I", "compare", "-rp", "10"]
        if cmd != "conn":
            args += ["-t", "a"]
        for extra in [[], ["--maximum-reconnect-times", "0"]]:
            case(f"bench {cmd} refused ({'zero' if extra else 'default'} retries)", compare,
                 args + extra, 1, b"ECONNREFUSED")
    for mode, marker in [("close", b"limit"), ("reset", b"ECONNRESET"), ("timeout", b"Connection closed")]:
        with fixture(mqtt_peer(mode)) as addr:
            for extra in ([[], ["--maximum-reconnect-times", "0"]] if mode == "close" else [["--maximum-reconnect-times", "0"]]):
                case(f"{mode} ({'zero' if extra else 'default'} retries)", compare,
                     ["conn", *addr, "-rp", "0" if mode == "timeout" else "20", *extra], 0, marker, b"", 38)
    for v311, reason in [(False, 134), (False, 135), (True, 4), (True, 5)]:
        with fixture(mqtt_peer("connack", reason, v311)) as addr:
            case(f"CONNACK {reason}", compare, ["conn", *addr, "-V", "3.1.1" if v311 else "5"], 0, b"refused")
    for mode, qos, reason in [("puback", "1", 135), ("pubrec", "2", 151), ("pubcomp", "2", 146)]:
        with fixture(mqtt_peer(mode, reason)) as addr:
            case(f"{mode.upper()} {reason}", compare, ["pub", *addr, "-t", "a", "-q", qos], 1, b"Publish error:")
    with fixture(mqtt_peer("disconnect", 142)) as addr:
        case("DISCONNECT session takeover", compare, ["conn", *addr, "-rp", "0"], 0, b"Session taken over")
    with fixture(mqtt_peer("suback", 135)) as addr:
        case("SUBACK denied", compare, ["sub", *addr, "-t", "a"], 1, b"135")
    tls_case(directory)
    case("TLS ETIMEDOUT (error mapping)", tls_connect_timeout)
    topic = PREFIX + "/pub"
    for name, args, data in [
        ("qos0", ["-q", "0"], b""), ("qos1", ["-q", "1"], b""), ("qos2", ["-q", "2"], b""),
        ("-M", ["-M"], b"a\nb\n"), ("-s", ["-s"], b"a\nb\n"),
        ("-s -M", ["-s", "-M"], b"a\n\nb\n"), ("retain", ["-r"], b""),
        ("generated size", ["-S", "2.5k"], b""),
    ]:
        case("pub " + name, compare, ["pub", *BROKER, "-t", topic, *args], 0, b"published", data)
    for label, args, data, messages in [
        ("multiline", ["-s", "-M"], b"one\r\n\r\ntwo\n", 2),
        ("stdin", ["-s"], b"one\ntwo\n", 1),
        ("base64", ["-f", "base64", "-m", " S!G VsbG8"], b"", 1),
        ("hex", ["-f", "hex", "-m", "ab de 🦀"], b"", 1),
    ]:
        case("pub payload " + label, published_bodies, label, args, data, messages)
    case("malformed JSON", compare, ["pub", *BROKER, "-t", topic, "-f", "json", "-m", '{"a":}'], 1, b"SyntaxError")
    publish(topic, ["-r", "-m", ""])
    case("conn success / SIGINT", conn_sigint)
    case("sub multiple identifiers on one packet", multiple_identifiers)
    for qos in ["0", "1", "2"]:
        case("sub repeated alias QoS " + qos, alias_reuse, qos)
    for filters in [["a#b"], ["a", "a/+b"]]:
        case("sub invalid filter " + filters[-1], compare, ["sub", *BROKER, "-t", *filters], 1, b"Invalid topic")
    for name, sub, pub in [
        ("qos0-empty", ["-v"], ["-m", ""]), ("qos1", ["-v", "-q", "1"], ["-m", "one", "-q", "1"]),
        ("qos2-retain", ["-v", "-q", "2"], ["-m", "two", "-q", "2", "-r"]),
        ("buffer50", ["-v"], ["-m", "x" * 50]), ("buffer51", ["-v"], ["-m", "x" * 51]),
        ("buffer20k", ["-v"], ["-m", "x" * 20000]),
        ("v5-properties", ["-v", "-si", "17", "--topic-alias-maximum", "10"],
         ["-m", "hi", "-pf", "-e", "600", "-ct", "text/plain", "-rt", "reply/to", "-cd", "🦀",
          "-up", "unit: C", "-up", "other: a'b", "-up", "unit: F"]),
        ("unicode-user-properties", ["-v"], ["-m", "hi", *[
            flag for value in ["a", "表", "木", "a\u0301", "👩‍💻", "b", "c", "ee", "x"]
            for flag in ("-up", f"g: {value}")]]),
        ("user-properties", [], ["-m", "hi", "-up", "quoted key: a'b\"c", "-up", "backslash: a\\b"]),
        ("binary", ["-v", "-f", "binary"], ["-f", "hex", "-m", "00ff817e"]),
        ("hex", ["-f", "hex"], ["-m", "hello-world"]), ("base64", ["-f", "base64"], ["-m", "hello"]),
        ("json", ["-f", "json"], ["-m", '{"big":12345678901234567890}']),
        ("clean", ["--output-mode", "clean"], ["-m", "hello", "-up", "k: v", "-ct", "text/plain", "-e", "600"]),
        ("clean-v311", ["--output-mode", "clean", "-V", "3.1.1"], ["-m", "hello", "-V", "3.1.1"]),
    ]:
        case("sub " + name, subscription, name, sub, pub)


if __name__ == "__main__":
    os.chdir(Path(__file__).resolve().parents[1])
    require_node_version()
    with tempfile.TemporaryDirectory(prefix="mqttx-compare-") as directory:
        os.environ["HOME"] = directory
        main(directory)
    print(f"{passed} PASS, {failed} FAIL")
    sys.exit(bool(failed))
