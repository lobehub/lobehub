"""LobeHub's local-system tools, run in the task's own container.

``eval.cjs local-system`` in LobeHub's container passes on what LobeHub asks for, one JSON object per line.
LobeHub's own program in the task's container answers it, so the tools are the ones a user has on their
computer. This puts the program there, starts it once, and connects the two.
"""

from __future__ import annotations

import asyncio
import tempfile
from pathlib import Path

from harbor.environments.base import BaseEnvironment

from .sandbox import MAX_LINE

TARGET = "/opt/lobehub-local-system"
PROGRAM = (f"{TARGET}/ld.so", "--library-path", f"{TARGET}/lib", f"{TARGET}/node", f"{TARGET}/local-system.cjs")


class LocalSystem:
    def __init__(self, environment: BaseEnvironment, docker, lobehub: str, main: str, entry: tuple[str, ...]):
        self.environment = environment
        self.docker = docker
        self.lobehub = lobehub
        self.main = main
        self.entry = entry
        self.processes: list[asyncio.subprocess.Process] = []
        self.pumps: list[asyncio.Task[None]] = []

    async def start(self) -> None:
        runtime = (await self.docker("exec", self.lobehub, *self.entry, "local-system-runtime")).strip()
        with tempfile.TemporaryDirectory(prefix="lobehub-local-system-") as folder:
            await self.docker("cp", f"{self.lobehub}:{runtime}", f"{folder}/runtime")
            await self.docker("cp", str(Path(folder) / "runtime"), f"{self.main}:{TARGET}")

        tools = await self.open("docker", "exec", "-i", *self.exec_options(), self.main, *PROGRAM)
        server = await self.open("docker", "exec", "-i", self.lobehub, *self.entry, "local-system")
        self.pumps = [
            asyncio.create_task(self.pump(server.stdout, tools.stdin)),
            asyncio.create_task(self.pump(tools.stdout, server.stdin)),
        ]

    def exec_options(self) -> list[str]:
        """As Harbor runs a command in ``main``: same directory, user and variables."""
        environment = self.environment
        options: list[str] = []
        if workdir := environment.task_env_config.workdir:
            options += ["-w", str(workdir)]
        for name, value in (environment._merge_env(None) or {}).items():
            options += ["-e", f"{name}={value}"]
        if (user := environment.default_user) is not None:
            options += ["-u", str(user)]
        return options

    async def open(self, *command: str) -> asyncio.subprocess.Process:
        process = await asyncio.create_subprocess_exec(
            *command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, limit=MAX_LINE
        )
        self.processes.append(process)
        assert process.stdout
        if not await process.stdout.readline():
            raise RuntimeError("LobeHub's local-system did not start")
        return process

    @staticmethod
    async def pump(source: asyncio.StreamReader, target: asyncio.StreamWriter) -> None:
        try:
            while line := await source.readline():
                target.write(line)
                await target.drain()
        finally:
            # The other side stops as well, and LobeHub's calls fail instead of waiting.
            target.close()

    async def stop(self) -> None:
        for pump in self.pumps:
            pump.cancel()
        await asyncio.gather(*self.pumps, return_exceptions=True)
        for process in self.processes:
            if process.returncode is None:
                process.kill()
                await process.wait()
