// Embedded in the single-file CLI. The helper needs only the managed Linux image's system
// Python 3 and procfs. A process group alone cannot reclaim a grandchild that called setsid().
// No command, cwd, or credential enters the supervisor's argv or the Node spawn debug log.
export const credentialSupervisor = String.raw`
import ctypes, json, os, resource, selectors, signal, subprocess, sys, time

LIMIT = 65536
FAILED = {'success': False, 'error': 'Managed command failed'}

def redact(raw, values):
    text = raw.decode('utf-8', 'replace')
    # Mark the union of matches against the original text. Replacing values one by one
    # misses overlapping credentials. A suffix can be an interrupted credential write.
    edges = [0] * (len(text) + 1)
    for value in values:
        # KMP also bounds time for repetitive values and highly overlapping output.
        prefix, matched = [0] * len(value), 0
        for i in range(1, len(value)):
            while matched and value[i] != value[matched]: matched = prefix[matched-1]
            if value[i] == value[matched]: matched += 1
            prefix[i] = matched
        matched = 0
        for i, char in enumerate(text):
            while matched and char != value[matched]: matched = prefix[matched-1]
            if char == value[matched]: matched += 1
            if matched == len(value):
                edges[i+1-matched] += 1
                edges[i+1] -= 1
                matched = prefix[matched-1]
        if matched: edges[len(text)-matched] += 1
    parts, depth = [], 0
    for i, char in enumerate(text):
        before, depth = depth, depth + edges[i]
        if not depth: parts.append(char)
        elif not before: parts.append('[redacted]')
    result = ''.join(parts)
    # A very short credential could itself occur in the marker.
    return '' if any(v in result for v in values) else result

def child_pids(children, my_pid_bytes, proc_root='/proc'):
    if children is not None:
        children.seek(0)
        return [int(pid) for pid in children.read().split()]
    # Fallback for Linux kernels built without CONFIG_PROC_CHILDREN (e.g. Kata guest kernels).
    # Kernel-populated ppid in /proc/<pid>/stat preserves the same subreaper ownership check.
    pids = []
    with os.scandir(proc_root) as entries:
        for entry in entries:
            if not (entry.name.isascii() and entry.name.isdigit()): continue
            try:
                with open(f'{proc_root}/{entry.name}/stat', 'rb') as stat:
                    data = stat.read()
            except OSError: continue
            end = data.rfind(b')')
            if end < 0: continue
            fields = data[end + 1:].split()
            if len(fields) >= 2 and fields[1] == my_pid_bytes:
                pids.append(int(entry.name))
    return pids

def reap(children, my_pid_bytes):
    # When a child dies, its remaining children are reparented here, even if they
    # daemonized. Do not reap PIDs until after signalling (no PID reuse race).
    while True:
        for pid in child_pids(children, my_pid_bytes):
            try: os.kill(pid, signal.SIGKILL)
            except ProcessLookupError: pass
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
            if not pid: time.sleep(0.005)
        except ChildProcessError: return

def isolate_processes():
    # Landlock domains prevent ptrace (including /proc/<pid>/environ and fd access)
    # outside the domain. Scope signals too: even the same UID cannot kill the
    # supervisor to orphan descendants. No filesystem rights are handled here;
    # the separate authenticated sandbox policy still owns file/network access.
    if os.uname().machine not in ('aarch64', 'x86_64'): raise RuntimeError()
    libc = ctypes.CDLL(None)
    rules = (ctypes.c_uint64 * 3)(0, 0, 2)  # LANDLOCK_SCOPE_SIGNAL, ABI >= 6
    fd = libc.syscall(444, ctypes.byref(rules), ctypes.sizeof(rules), 0)  # landlock_create_ruleset
    if fd < 0: raise RuntimeError()
    try:
        if libc.syscall(446, fd, 0) != 0: raise RuntimeError()  # landlock_restrict_self
    finally: os.close(fd)

def run():
    os.setsid()  # Terminal signals must not interrupt the subreaper before it handles parent EOF.
    prctl = ctypes.CDLL(None).prctl
    # PR_SET_DUMPABLE(0), PR_SET_CHILD_SUBREAPER, PR_SET_NO_NEW_PRIVS. Refuse rather than
    # handing a secret to a process without the expected lifecycle and inspection protections.
    if any(prctl(op, arg, 0, 0, 0) != 0 for op, arg in ((4, 0), (36, 1), (38, 1))): return FAILED
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    # Bound per-process address space without relaxing an existing stricter host limit.
    memory = min([4 * 1024**3] + [v for v in resource.getrlimit(resource.RLIMIT_AS) if v >= 0])
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    spec = json.loads(sys.stdin.buffer.readline())
    my_pid_bytes = str(os.getpid()).encode()
    try: children = open('/proc/thread-self/children', 'rb', buffering=0)
    except FileNotFoundError:
        if not os.path.exists('/proc/self/stat'): return FAILED
        children = None
    try:
        with selectors.DefaultSelector() as sel:
            sel.register(sys.stdin, selectors.EVENT_READ, None)  # parent EOF cancels the job
            stdout, stderr = bytearray(), bytearray()
            env = {**spec['baseEnv'], **spec['env'], '_LH_MANAGED_COMMAND': spec['command']}
            deadline = time.monotonic() + spec['timeoutMs'] / 1000
            proc = subprocess.Popen(spec['argv'], cwd=spec.get('cwd'), env=env,
                                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    preexec_fn=isolate_processes)
            try:
                sel.register(proc.stdout, selectors.EVENT_READ, stdout)
                sel.register(proc.stderr, selectors.EVENT_READ, stderr)
                while True:
                    if time.monotonic() >= deadline: return FAILED
                    # Reclaim descendants immediately on leader exit, not on pipe EOF: a
                    # background process may still own either descriptor.
                    code = proc.poll()
                    if code is not None:
                        reap(children, my_pid_bytes)
                        if len(sel.get_map()) == 1: break
                    for key, _ in sel.select(0.05):
                        if key.data is None: return FAILED
                        chunk = os.read(key.fd, 16384)
                        if chunk:
                            if len(stdout) + len(stderr) + len(chunk) > LIMIT: return FAILED
                            key.data.extend(chunk)
                        else: sel.unregister(key.fd)
            finally:
                reap(children, my_pid_bytes)
            if code < 0: return FAILED
            result = {'success': code == 0, 'exitCode': code,
                      'stdout': redact(stdout, spec['env'].values()), 'stderr': redact(stderr, spec['env'].values())}
            if len(result['stdout'].encode()) + len(result['stderr'].encode()) > LIMIT: return FAILED
            return result
    finally:
        if children is not None: children.close()

try: result = run()
except Exception: result = FAILED  # Exceptions and tracebacks may contain redeemed fields.
sys.stdout.write(json.dumps(result, ensure_ascii=False))
`;
