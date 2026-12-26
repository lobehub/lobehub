/**
 * Runs one share visitor's tool worker inside a kernel-enforced fence, and
 * keeps it inside its limits. Embedded in the single-file CLI; needs only the
 * system's Python 3 and Landlock: no extra package, no root and no user
 * namespace, which not every Linux grants.
 *
 * The fence is a Landlock ruleset plus a seccomp filter, applied to the worker
 * before it starts and inherited by everything it runs:
 *
 * - Landlock (ABI >= 6) names the only paths that can be opened, the single
 *   TCP port that can be connected to (this device's egress proxy), and keeps
 *   signals and abstract sockets inside. The rule knows the port, not the
 *   address, so the proxy listens on a random one no service is expected on.
 * - seccomp closes what Landlock does not cover: unix sockets (the machine's
 *   own control socket), UDP, MPTCP and TCP Fast Open (both skip the TCP port
 *   rule), io_uring, inotify, SysV/POSIX IPC and keyrings shared by the uid,
 *   and a chmod by path, which could lock the owner out of their own files.
 *
 * The supervisor stays outside the fence. It ends every descendant when its
 * stdin closes, so nothing outlives the CLI process that started it.
 *
 * Still possible from inside, on a path the visitor can already name: seeing
 * whether it exists (`stat`), changing its times, and giving it a mode that keeps
 * every access of the owner and lets nobody else write it (at most 755). Its content and any directory listing are
 * refused, and nothing outside the visitor's directory can be written.
 */
export const visitorFenceSupervisor = String.raw`
import ctypes, errno, json, os, resource, select, shutil, signal, socket, struct, sys, time

libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long

def syscall(nr, *args):
    result = libc.syscall(ctypes.c_long(nr), *[a if isinstance(a, ctypes._SimpleCData) or not isinstance(a, int) else ctypes.c_long(a) for a in args])
    if result < 0: raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
    return result

def prctl(option, arg):
    if libc.prctl(option, ctypes.c_ulong(arg), ctypes.c_ulong(0), ctypes.c_ulong(0), ctypes.c_ulong(0)) != 0:
        raise OSError(ctypes.get_errno(), 'prctl')

# --- Landlock ---------------------------------------------------------------
FS_READ = 1 << 0 | 1 << 2 | 1 << 3                     # execute, read file, read dir
FS_ALL = (1 << 16) - 1                                 # every right up to ABI 5
FS_FILE = 1 << 0 | 1 << 1 | 1 << 2 | 1 << 14 | 1 << 15 # the rights a single file takes
FS_DELETE = FS_READ | 1 << 4 | 1 << 5                  # and remove dirs and files
FS_WRITE = FS_ALL & ~(1 << 6 | 1 << 11 | 1 << 15)      # no device nodes, no device ioctl
NET_BIND, NET_CONNECT = 1, 2

def landlock_abi():
    try: return syscall(444, 0, 0, 1)
    except OSError: return 0

def allow_path(ruleset, path, rights, missing_ok):
    try: fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
    except OSError:
        if missing_ok: return
        raise
    try:
        if not os.path.isdir('/proc/self/fd/%d' % fd): rights &= FS_FILE
        rule = ctypes.create_string_buffer(struct.pack('=Qi', rights, fd), 12)
        syscall(445, ruleset, 1, ctypes.byref(rule), 0)
    finally: os.close(fd)

def apply_landlock(policy):
    if landlock_abi() < 6: raise RuntimeError('landlock')
    attr = (ctypes.c_uint64 * 3)(FS_ALL, NET_BIND | NET_CONNECT, 3)
    ruleset = syscall(444, ctypes.byref(attr), ctypes.sizeof(attr), 0)
    try:
        for path in policy['systemPaths']: allow_path(ruleset, path, FS_READ, True)
        for path in policy['devicePaths']: allow_path(ruleset, path, 1 << 1 | 1 << 2 | 1 << 15, True)
        for path in policy['readPaths']: allow_path(ruleset, path, FS_READ, False)
        if policy.get('full'):
            allow_path(ruleset, policy['root'], FS_DELETE, False)
            allow_path(ruleset, os.path.join(policy['root'], '.tmp'), FS_WRITE, False)
        else: allow_path(ruleset, policy['root'], FS_WRITE, False)
        port = (ctypes.c_uint64 * 2)(NET_CONNECT, policy['proxyPort'])
        syscall(445, ruleset, 2, ctypes.byref(port), 0)
        syscall(446, ruleset, 0)
    finally: os.close(ruleset)

# --- seccomp ----------------------------------------------------------------
NAMES = ('socket socketpair sendto sendmsg sendmmsg clone clone3 unshare setns mount umount2 pivot_root '
         'chroot ptrace process_vm_readv process_vm_writev kcmp keyctl add_key request_key bpf '
         'perf_event_open userfaultfd open_by_handle_at inotify_add_watch fanotify_init shmget shmat shmctl '
         'semget semop semctl semtimedop msgget msgsnd msgrcv msgctl mq_open mq_unlink prlimit64 setpriority '
         'sched_setaffinity sched_setscheduler sched_setparam sched_setattr ioprio_set fchmod fchmodat '
         'fchown fchownat setxattr lsetxattr fsetxattr removexattr lremovexattr fremovexattr').split()
NUMBERS = {
    'x86_64': (0xC000003E, dict(zip(NAMES, (
        41, 53, 44, 46, 307, 56, 435, 272, 308, 165, 166, 155,
        161, 101, 310, 311, 312, 250, 248, 249, 321,
        298, 323, 304, 254, 300, 29, 30, 31,
        64, 65, 66, 220, 68, 69, 70, 71, 240, 241, 302, 141,
        203, 144, 142, 314, 251, 91, 268,
        93, 260, 188, 189, 190, 197, 198, 199)),
        chmod=90, chown=92, lchown=94)),
    'aarch64': (0xC00000B7, dict(zip(NAMES, (
        198, 199, 206, 211, 269, 220, 435, 97, 268, 40, 39, 41,
        51, 117, 270, 271, 272, 219, 217, 218, 280,
        241, 282, 265, 27, 262, 194, 196, 195,
        190, 193, 191, 192, 186, 189, 188, 187, 180, 181, 261, 140,
        122, 119, 118, 274, 30, 52, 53,
        55, 54, 5, 6, 7, 14, 15, 16)))),
}
# Same number on every architecture.
for _, numbers in NUMBERS.values():
    numbers.update(io_uring_setup=425, io_uring_enter=426, io_uring_register=427, pidfd_getfd=438,
                   mount_setattr=442, open_tree=428, move_mount=429, fsopen=430, fsmount=432,
                   fchmodat2=452, setxattrat=463, removexattrat=466, file_setattr=469)

LD, AND, JEQ, JSET, JGE, RET = 0x20, 0x54, 0x15, 0x45, 0x35, 0x06
ALLOW, KILL = 0x7fff0000, 0x80000000
def fail(code): return [(RET, 0, 0, 0x00050000 | code)]
def arg(index): return (LD, 0, 0, 16 + 8 * index)
def one_of(values, code):
    # Continue when A is one of the values, otherwise return the error.
    return [(JEQ, len(values) - i, 0, v) for i, v in enumerate(values)] + fail(code)
def unless(flags, index, code): return [arg(index), (JSET, 0, 1, flags)] + fail(code)
def own_only(index): return [arg(index)] + one_of([0], errno.EPERM)
def keep_owner_access(index):
    # A chmod names its target by path, which a filter cannot read, so it judges the mode: only
    # one that leaves the owner every access goes through, and no other is reported as done. It
    # can then never take a file away from the machine's owner or from another visitor. One that
    # opens a file for others to write is refused: it exposes the file, and ssh ignores a key or
    # a configuration others can write.
    return [arg(index), (AND, 0, 0, 0o7722), (JEQ, 5, 0, 0o700), arg(index), (AND, 0, 0, 0o7700),
            (JEQ, 0, 1, 0o700)] + fail(errno.EPERM) + fail(0)

def seccomp_program(machine):
    audit, numbers = NUMBERS[machine]
    rules = {
        'socket': [arg(0)] + one_of([2, 10], errno.EAFNOSUPPORT)
                  + [arg(1), (AND, 0, 0, 0xf)] + one_of([1], errno.EACCES)
                  + [arg(2)] + one_of([0, 6], errno.EPROTONOSUPPORT),
        # A connected pair only: a datagram one could be pointed at another socket's path.
        'socketpair': [arg(1), (AND, 0, 0, 0xf)] + one_of([1, 5], errno.EACCES),
        'sendto': unless(0x20000000, 3, errno.EOPNOTSUPP),
        'sendmsg': unless(0x20000000, 2, errno.EOPNOTSUPP),
        'sendmmsg': unless(0x20000000, 3, errno.EOPNOTSUPP),
        'clone': unless(0x7E020000, 0, errno.EPERM),
        'prlimit64': own_only(0), 'setpriority': own_only(1), 'ioprio_set': own_only(1),
        'sched_setaffinity': own_only(0), 'sched_setscheduler': own_only(0),
        'sched_setparam': own_only(0), 'sched_setattr': own_only(0),
        'chmod': keep_owner_access(1), 'fchmod': keep_owner_access(1),
        'fchmodat': keep_owner_access(2), 'fchmodat2': keep_owner_access(2),
    }
    codes = {'clone3': errno.ENOSYS, 'io_uring_setup': errno.ENOSYS, 'fchmodat2': errno.ENOSYS,
             'inotify_add_watch': errno.ENOSPC}
    codes.update({name: errno.EOPNOTSUPP for name in numbers if 'xattr' in name})
    program = [(LD, 0, 0, 4), (JEQ, 1, 0, audit), (RET, 0, 0, KILL), (LD, 0, 0, 0)]
    # The x32 table of an x86-64 kernel has numbers of its own.
    if machine == 'x86_64': program += [(JGE, 0, 1, 0x40000000), (RET, 0, 0, KILL)]
    for name, number in numbers.items():
        body = rules.get(name)
        body = body + [(RET, 0, 0, ALLOW)] if body else fail(codes.get(name, errno.EPERM))
        program += [(JEQ, 0, len(body), number)] + body
    return program + [(RET, 0, 0, ALLOW)]

class Filter(ctypes.Structure):
    _fields_ = [('code', ctypes.c_uint16), ('jt', ctypes.c_uint8), ('jf', ctypes.c_uint8), ('k', ctypes.c_uint32)]
class Program(ctypes.Structure):
    _fields_ = [('len', ctypes.c_uint16), ('filter', ctypes.POINTER(Filter))]

def apply_seccomp():
    machine = os.uname().machine
    if machine not in NUMBERS: raise RuntimeError('arch')
    rules = seccomp_program(machine)
    filters = (Filter * len(rules))(*[Filter(*rule) for rule in rules])
    program = Program(len(rules), filters)
    syscall({'x86_64': 317, 'aarch64': 277}[machine], 1, 0, ctypes.byref(program))

def enter_fence(policy):
    prctl(38, 1)  # PR_SET_NO_NEW_PRIVS
    apply_landlock(policy)
    apply_seccomp()

# --- probe ------------------------------------------------------------------
def refused(action, *codes):
    try: action()
    except OSError as e: return e.errno in codes
    return False

def probe(policy):
    # The kernel accepting the rules is not enough: check that they hold here.
    pid = os.fork()
    if pid == 0:
        try:
            enter_fence(policy)
            with open(os.path.join(policy['root'], '.probe'), 'w') as f: f.write('ok')
            os.unlink(os.path.join(policy['root'], '.probe'))
            ok = (refused(lambda: open(policy['canary']), errno.EACCES)
                  and refused(lambda: os.listdir(os.path.dirname(policy['canary'])), errno.EACCES)
                  and refused(lambda: open('/proc/1/cmdline'), errno.EACCES)
                  and refused(lambda: socket.socket(socket.AF_UNIX), errno.EAFNOSUPPORT)
                  and refused(lambda: socket.socket(socket.AF_INET, socket.SOCK_DGRAM), errno.EACCES)
                  and refused(lambda: socket.create_connection(('127.0.0.1', policy['proxyPort'] - 1), 1), errno.EACCES)
                  and refused(lambda: os.kill(os.getppid(), 0), errno.EPERM))
            os._exit(0 if ok else 3)
        except BaseException: os._exit(4)
    return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 0

# --- supervision ------------------------------------------------------------
PAGE = os.sysconf('SC_PAGE_SIZE')

def descendants():
    children = {}
    for name in os.listdir('/proc'):
        if not name.isdigit(): continue
        try:
            with open('/proc/%s/stat' % name, 'rb') as f: data = f.read()
        except OSError: continue
        fields = data[data.rfind(b')') + 2:].split()
        if fields[0] == b'Z': continue
        children.setdefault(int(fields[1]), []).append((int(name), int(fields[21]) * PAGE))
    found, queue = [], [os.getpid()]
    while queue:
        for pid, rss in children.get(queue.pop(), ()):
            found.append((pid, rss))
            queue.append(pid)
    return found

def kill_tree(keep=()):
    # Stop everything before killing it, or a process that keeps forking outruns the loop.
    for sig in (signal.SIGSTOP, signal.SIGKILL):
        for _ in range(3):
            for pid, _rss in descendants():
                if pid in keep: continue
                try: os.kill(pid, sig)
                except OSError: pass

def usage(root):
    total, queue = 0, [root]
    while queue:
        try: entries = os.scandir(queue.pop())
        except OSError: continue
        with entries:
            for entry in entries:
                try: info = entry.stat(follow_symlinks=False)
                except OSError: continue
                total += max(info.st_blocks * 512, 4096)
                if entry.is_dir(follow_symlinks=False): queue.append(entry.path)
    return total

def clear_temporary(root):
    # A visitor can leave a link here; it goes, never what it points to.
    path = os.path.join(root, '.tmp')
    if os.path.islink(path) or os.path.isfile(path): os.unlink(path)
    else: shutil.rmtree(path, ignore_errors=True)
    os.makedirs(path, 0o700, exist_ok=True)

def machine_full(policy):
    # Every visitor has a limit, but not their number: the owner keeps the last of the disk.
    disk = os.statvfs(policy['root'])
    return disk.f_bavail * disk.f_frsize < policy['limits']['diskReserve']

def start_worker(policy, file_size):
    pid = os.fork()
    if pid: return pid
    try:
        prctl(1, signal.SIGKILL)  # PR_SET_PDEATHSIG
        if os.getppid() == 1: os._exit(125)
        os.setsid()
        os.umask(os.umask(0o022) | 0o022)
        null = os.open('/dev/null', os.O_RDWR)
        os.dup2(null, 0)
        os.dup2(null, 1)
        os.closerange(4, 256)
        # The kernel ends a visitor's process before one of the owner's when memory runs out,
        # and gives the owner's work the processor first.
        with open('/proc/self/oom_score_adj', 'w') as f: f.write('1000')
        os.nice(10)
        limits = policy['limits']
        for kind, value in ((resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, file_size),
                            (resource.RLIMIT_CPU, limits['cpuSeconds']), (resource.RLIMIT_NOFILE, 4096)):
            hard = resource.getrlimit(kind)[1]
            value = value if hard == resource.RLIM_INFINITY else min(value, hard)
            resource.setrlimit(kind, (value, value))
        os.chdir(policy['root'])
        enter_fence(policy)
        os.execve(policy['argv'][0], policy['argv'], policy['env'])
    except BaseException as e:
        os.write(2, ('fence: %s' % type(e).__name__).encode())
        os._exit(126)

def emit(event):
    try: os.write(1, (json.dumps(event) + '\n').encode())
    except OSError: pass

FULL_MARGIN = 16 << 20

def supervise(policy):
    limits = policy['limits']
    os.setsid()
    prctl(36, 1)  # PR_SET_CHILD_SUBREAPER: a daemonized grandchild comes back here
    signal.signal(signal.SIGTERM, lambda *_: (kill_tree(), os._exit(0)))
    is_full = lambda: usage(policy['root']) > limits['disk'] or machine_full(policy)
    # The limit is noticed only after the write, so a full directory is closed to writes by the
    # fence itself: a command there reads and deletes. Its own output goes to the temporary
    # directory, emptied each time, so that nothing adds up from one session to the next.
    full = is_full()
    if full:
        clear_temporary(policy['root'])
        full = is_full()
    policy['full'] = full
    ceiling = usage(policy['root']) + FULL_MARGIN if full else limits['disk']
    emit({'event': 'ready', 'full': full})
    worker = start_worker(policy, FULL_MARGIN if full else limits['disk'])
    next_disk = 0
    dirty = False
    while True:
        if select.select([0], [], [], 0.5)[0]:
            if not os.read(0, 4096): break  # the CLI closed the fence, or is gone
            dirty = True                    # a call started or ended: its own writes count too
        code = None
        while True:
            try: pid, status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError: break
            if not pid: break
            if pid == worker: code = os.waitstatus_to_exitcode(status)
        if code is not None:
            emit({'event': 'exit', 'code': code})
            break
        tree = descendants()
        over = ('processes' if len(tree) > limits['processes']
                else 'memory' if sum(rss for _, rss in tree) > limits['memory'] else None)
        now = time.monotonic()
        if not over and now >= next_disk and (dirty or len(tree) > 1):
            dirty = False
            used = usage(policy['root'])
            next_disk = time.monotonic() + max(2, 10 * (time.monotonic() - now))
            if used > ceiling or (not full and machine_full(policy)): over = 'disk'
        if over:
            emit({'event': 'limit', 'kind': over})
            if over == 'disk': break  # the next fence starts with the full directory's own rules
            kill_tree(keep=(worker,))
            # The worker itself is what is too large.
            if over == 'memory' and sum(rss for _, rss in descendants()) > limits['memory']: break
    kill_tree()
    while True:
        try: os.waitpid(-1, 0)
        except ChildProcessError: break

policy = json.loads(sys.stdin.buffer.readline())
if policy.get('probe'): sys.stdout.write('supported' if probe(policy) else 'unsupported')
else: supervise(policy)
`;
