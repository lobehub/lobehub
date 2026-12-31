"""LobeHub's sandbox, answered from the task's own container.

LobeHub is set to Onlyboxes. ``eval.cjs sandbox`` in its container passes on what it asks for, one
JSON object per line, and this runs it through Harbor. Only the part of Onlyboxes' API that LobeHub calls
is here. LobeHub's container uploads an exported file itself, so here it is only read.
"""

from __future__ import annotations

import asyncio
import base64
import json
import mimetypes
import shlex
import tempfile
import time
import uuid
from typing import Any

from harbor.environments.base import BaseEnvironment

LEASE_MS = 900_000
# Linux takes no longer argument than 128 KiB
MAX_ARGUMENT = 100_000
# a file the agent writes arrives as one line
MAX_LINE = 256 * 1024 * 1024


class Sandbox:
    def __init__(self, environment: BaseEnvironment):
        self.environment = environment
        self.tasks: dict[str, dict[str, Any]] = {}
        self.jobs: dict[str, asyncio.Task[None]] = {}
        self.answers: set[asyncio.Task[None]] = set()
        self.reader: asyncio.Task[None] | None = None
        self.process: asyncio.subprocess.Process | None = None

    async def start(self, *command: str) -> None:
        self.process = await asyncio.create_subprocess_exec(
            *command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, limit=MAX_LINE
        )
        assert self.process.stdout
        if not await self.process.stdout.readline():
            raise RuntimeError("LobeHub's sandbox did not start")
        self.reader = asyncio.create_task(self.read())

    async def stop(self) -> None:
        for task in [self.reader, *self.answers, *self.jobs.values()]:
            if task:
                task.cancel()
        if self.process and self.process.returncode is None:
            self.process.kill()
            await self.process.wait()

    async def read(self) -> None:
        assert self.process and self.process.stdout
        while line := await self.process.stdout.readline():
            answer = asyncio.create_task(self.reply(json.loads(line)))
            self.answers.add(answer)
            answer.add_done_callback(self.answers.discard)

    async def reply(self, request: dict[str, Any]) -> None:
        try:
            status, body = await self.answer(request["path"], request.get("body") or {})
        except Exception as error:
            status, body = 502, {"error": str(error)[-2000:]}
        assert self.process and self.process.stdin
        self.process.stdin.write(json.dumps({"id": request["id"], "status": status, "body": body}).encode() + b"\n")
        await self.process.stdin.drain()

    async def answer(self, path: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        match path.strip("/").split("/")[2:]:  # /api/v1/…
            case ["commands", "terminal"]:
                try:
                    return 200, await self.terminal(body, body.get("timeout_ms"))
                except TimeoutError as error:
                    return 504, {"error": str(error)}
            case ["tasks"]:
                id = str(uuid.uuid4())
                task = self.tasks[id] = {"task_id": id, "status": "running"}
                self.jobs[id] = asyncio.create_task(self.work(task, body))
                await asyncio.wait([self.jobs[id]], timeout=body.get("wait_ms", 1500) / 1000)
                return (202 if task["status"] == "running" else 200), task
            case ["tasks", id, *rest] if id in self.tasks:
                if rest == ["cancel"] and self.tasks[id]["status"] == "running":
                    self.jobs[id].cancel()
                    await asyncio.wait([self.jobs[id]])
                return 200, self.tasks[id]
        return 404, {"error": "not found"}

    async def work(self, task: dict[str, Any], body: dict[str, Any]) -> None:
        try:
            if body["capability"] == "terminalExec":
                task["result"] = await self.terminal(body["input"], body.get("timeout_ms"))
            elif body["capability"] == "terminalResource" and body["input"].get("action") == "export":
                task["result"] = await self.read_file(body["input"]["file_path"])
            else:
                raise ValueError(f"unsupported: {body['capability']}")
            task["status"] = "succeeded"
        except asyncio.CancelledError:
            task["status"] = "canceled"
        except Exception as error:
            code = "timeout" if isinstance(error, TimeoutError) else "execution_failed"
            task |= {"status": "failed", "error": {"code": code, "message": str(error)[-2000:]}}

    async def terminal(self, input: dict[str, Any], timeout_ms: int | None) -> dict[str, Any]:
        file = f"/tmp/.lobehub-{uuid.uuid4().hex}"
        # No login shell: /etc/profile would replace the PATH the task's image sets.
        command = f"sh -c {shlex.quote(input['command'])}"
        if len(command) > MAX_ARGUMENT:
            with tempfile.NamedTemporaryFile("w") as script:
                script.write(input["command"])
                script.flush()
                await self.environment.upload_file(script.name, f"{file}.sh")
            command = f"sh {file}.sh"
        # Harbor returns both streams as one, and stopping it leaves the command running: stderr goes to a
        # file, and so does the process group.
        wrapped = f"cut -d' ' -f5 /proc/self/stat >{file}.pid; {command} 2>{file}.err"
        seconds = max(1, (timeout_ms or 60_000) // 1000)
        try:
            async with asyncio.timeout(seconds):
                done = await self.environment.exec(wrapped)
        except (TimeoutError, asyncio.CancelledError) as error:
            await asyncio.shield(self.environment.exec(f"kill -TERM -- -$(cat {file}.pid); rm -f {file}.*"))
            if isinstance(error, TimeoutError):
                raise TimeoutError(f"The command was stopped after {seconds} seconds.") from None
            raise
        errors = await self.environment.exec(f"cat {file}.err; rm -f {file}.*")
        return {
            "session_id": input.get("session_id", ""),
            "created": False,
            "stdout": done.stdout or "",
            "stderr": errors.stdout or "",
            "exit_code": done.return_code,
            "lease_expires_unix_ms": int(time.time() * 1000) + LEASE_MS,
        }

    async def read_file(self, path: str) -> dict[str, Any]:
        done = await self.environment.exec(f"base64 < {shlex.quote(path)}")
        if done.return_code:
            raise RuntimeError((done.stdout or "").strip() or f"{path} could not be read.")
        blob = "".join((done.stdout or "").split())
        return {
            "file_path": path,
            "mime_type": mimetypes.guess_type(path)[0] or "application/octet-stream",
            "size_bytes": len(base64.b64decode(blob)),
            "blob": blob,
        }
