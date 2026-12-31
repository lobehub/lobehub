"""The sandbox against this machine's own shell: no Docker, no LobeHub."""

import asyncio
import base64
import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from lobehub.sandbox import MAX_ARGUMENT, Sandbox


class LocalShell:
    """Runs what Harbor would run in the container, and like it returns both streams as one."""

    def __init__(self):
        self.uploads = 0

    async def exec(self, command, **_):
        process = await asyncio.create_subprocess_exec(
            "bash", "-c", command, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, start_new_session=True
        )
        out, _ = await process.communicate()
        return SimpleNamespace(stdout=out.decode(), stderr=None, return_code=process.returncode)

    async def upload_file(self, source, target):
        self.uploads += 1
        with open(source) as src, open(target, "w") as dst:
            dst.write(src.read())


TERMINAL = "/api/v1/commands/terminal"
TASKS = "/api/v1/tasks"


@unittest.skipUnless(sys.platform == "linux", "reads /proc, as the container of a task has it")
class SandboxTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.shell = LocalShell()
        self.sandbox = Sandbox(self.shell)

    async def test_streams_and_exit_code_are_kept_apart(self):
        status, body = await self.sandbox.answer(TERMINAL, {"command": "echo out; echo err >&2; exit 7"})
        self.assertEqual((status, body["stdout"], body["stderr"], body["exit_code"]), (200, "out\n", "err\n", 7))

    async def test_quotes_and_heredocs(self):
        command = "python3 - <<'PY'\nprint('it\\'s \"fine\" $HOME')\nPY"
        _, body = await self.sandbox.answer(TERMINAL, {"command": command})
        self.assertEqual(body["stdout"], "it's \"fine\" $HOME\n")

    async def test_a_command_too_long_for_an_argument(self):
        text = "x" * (MAX_ARGUMENT * 2)
        _, body = await self.sandbox.answer(TERMINAL, {"command": f"cat <<'E' | wc -c\n{text}\nE"})
        self.assertEqual(body["stdout"].strip(), str(len(text) + 1))
        self.assertEqual(self.shell.uploads, 1)

    async def test_the_path_of_the_image_is_kept(self):
        path = f"/opt/venv/bin:{os.environ['PATH']}"
        with patch.dict(os.environ, PATH=path):
            for padding in ("", "#" * (MAX_ARGUMENT * 2)):
                _, body = await self.sandbox.answer(TERMINAL, {"command": f'echo "$PATH"\n{padding}'})
                self.assertEqual(body["stdout"].strip(), path)

    async def test_out_of_time_stops_the_command(self):
        status, body = await self.sandbox.answer(TERMINAL, {"command": "sleep 31.7; echo no", "timeout_ms": 1000})
        self.assertEqual(status, 504)
        self.assertIn("1 seconds", body["error"])
        self.assertEqual((await self.shell.exec("pgrep -f 'sleep 31[.]7'")).stdout, "")

    async def test_background_task(self):
        body = {"capability": "terminalExec", "input": {"command": "sleep 0.5; echo late"}, "wait_ms": 1}
        status, task = await self.sandbox.answer(TASKS, body)
        self.assertEqual((status, task["status"]), (202, "running"))
        await asyncio.sleep(1)
        _, task = await self.sandbox.answer(f"{TASKS}/{task['task_id']}", {})
        self.assertEqual((task["status"], task["result"]["stdout"]), ("succeeded", "late\n"))

    async def test_cancel(self):
        body = {"capability": "terminalExec", "input": {"command": "sleep 32.7"}, "wait_ms": 300}
        _, task = await self.sandbox.answer(TASKS, body)
        _, task = await self.sandbox.answer(f"{TASKS}/{task['task_id']}/cancel", {})
        self.assertEqual(task["status"], "canceled")
        self.assertEqual((await self.shell.exec("pgrep -f 'sleep 32[.]7'")).stdout, "")

    async def test_export_reads_the_file(self):
        with tempfile.NamedTemporaryFile(suffix=".md") as file:
            file.write(bytes(range(256)))
            file.flush()
            body = {"capability": "terminalResource", "input": {"action": "export", "file_path": file.name}}
            _, task = await self.sandbox.answer(TASKS, {**body, "wait_ms": 5000})
        self.assertEqual(base64.b64decode(task["result"]["blob"]), bytes(range(256)))
        self.assertEqual((task["result"]["mime_type"], task["result"]["size_bytes"]), ("text/markdown", 256))
        _, task = await self.sandbox.answer(TASKS, {**body, "wait_ms": 5000})
        self.assertEqual(task["status"], "failed")
        self.assertIn("No such file", task["error"]["message"])

    async def test_unknown(self):
        self.assertEqual((await self.sandbox.answer(f"{TASKS}/nope", {}))[0], 404)
        _, task = await self.sandbox.answer(TASKS, {"capability": "pythonExec", "input": {}})
        self.assertEqual(task["status"], "failed")


class WireTest(unittest.IsolatedAsyncioTestCase):
    async def test_answers_carry_the_id_of_their_request(self):
        echo = (
            "import json,sys\nprint('{\"ready\":true}',flush=True)\n"
            "print(json.dumps({'id':5,'path':'/api/v1/tasks/x','method':'GET'}),flush=True)\n"
            "print(sys.stdin.readline(),file=open(sys.argv[1],'w'))\n"
        )
        with tempfile.NamedTemporaryFile("r") as seen:
            sandbox = Sandbox(LocalShell())
            await sandbox.start(sys.executable, "-c", echo, seen.name)
            await sandbox.process.wait()
            await sandbox.stop()
            self.assertEqual(json.loads(seen.read()), {"id": 5, "status": 404, "body": {"error": "not found"}})


if __name__ == "__main__":
    unittest.main()
