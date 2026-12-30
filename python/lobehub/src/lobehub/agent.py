from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
from pathlib import Path
from typing import Any

from harbor.agents.base import BaseAgent
from harbor.agents.capabilities import AgentCapabilities
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

from .sandbox import Sandbox

IMAGE = "lobehub/lobehub:latest"
DATABASE_IMAGE = "paradedb/paradedb:latest-pg17"
ENTRY = ("/bin/node", "/app/eval.cjs")
SANDBOX = "lobe-cloud-sandbox"
# LobeHub's variables of a provider start with its id, except for these.
PROVIDER_VARIABLES = {
    "bedrock": ("AWS_", "ENABLED_AWS_BEDROCK"),
    "giteeai": ("GITEE_AI_",),
    "ollamacloud": ("OLLAMA_CLOUD_",),
    "tencentcloud": ("TENCENT_CLOUD_",),
}


async def docker(*args: str, input: str | None = None, env: dict[str, str] | None = None) -> str:
    process = await asyncio.create_subprocess_exec(
        "docker",
        *args,
        env={**os.environ, **(env or {})},
        stdin=asyncio.subprocess.PIPE if input is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        out, err = await process.communicate(input.encode() if input is not None else None)
    except asyncio.CancelledError:
        if process.returncode is None:
            process.kill()
        raise
    if process.returncode:
        raise RuntimeError(f"docker {args[0]} failed: {(err or out).decode(errors='replace')[-2000:]}")
    return out.decode()


class Agent(BaseAgent):
    """Starts LobeHub from its image beside the task, asks it the question, and takes it down again.

    LobeHub joins the networks of the task's ``main`` container, so it reaches the MCP servers the
    task declares, and its sandbox is that container: commands and files of the agent land there.

    Options (``--agent-kwarg``):
      image               the LobeHub image
      system_prompt_path  a file with the agent's system prompt, relative to the task's folder
      tools               LobeHub's built-in tools to switch on, as a JSON list
    """

    capabilities = AgentCapabilities(atif=True)

    def __init__(
        self,
        *args: Any,
        image: str | None = None,
        system_prompt_path: str | None = None,
        tools: list[str] | None = None,
        **kwargs: Any,
    ):
        super().__init__(*args, **kwargs)
        self.image = image or os.environ.get("LOBEHUB_IMAGE") or IMAGE
        self.system_prompt_path = system_prompt_path
        self.tools = [SANDBOX] if tools is None else tools
        if not self.model_name or "/" not in self.model_name:
            raise ValueError("LobeHub needs --model <provider>/<model>, such as deepseek/deepseek-chat")
        self.provider, self.model = self.model_name.split("/", 1)
        self.project: str | None = None
        self.sandbox: Sandbox | None = None

    @staticmethod
    def name() -> str:
        return "lobehub"

    def version(self) -> str:
        return self.image.rpartition(":")[2]

    def lobehub_env(self) -> dict[str, str]:
        """The settings of the model's provider on this machine, then what ``--agent-env`` gives."""
        prefix = re.sub(r"[^A-Z0-9]", "", self.provider.upper())
        prefixes = (f"{prefix}_", *PROVIDER_VARIABLES.get(self.provider, ()))
        settings = {k: v for k, v in os.environ.items() if k.startswith(prefixes) and v}
        return settings | self._extra_env

    def compose(self, networks: list[str], env: dict[str, str]) -> dict[str, Any]:
        # Only names are written down: docker compose reads the values from its own environment.
        return {
            "services": {
                "database": {
                    "image": DATABASE_IMAGE,
                    "command": ["postgres", "-c", "shared_preload_libraries=pg_search,pg_cron", "-c", "fsync=off"],
                    "environment": {"POSTGRES_DB": "lobehub", "POSTGRES_PASSWORD": None},
                    "healthcheck": {
                        "test": ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U postgres -d lobehub"],
                        "interval": "1s",
                        "retries": 120,
                    },
                    "networks": ["lobehub"],
                },
                "lobehub": {
                    "image": self.image,
                    "command": [ENTRY[1], "serve"],
                    "depends_on": {"database": {"condition": "service_healthy"}},
                    "environment": {"DATABASE_URL": None, **dict.fromkeys(env)},
                    "healthcheck": {
                        "test": ["CMD", *ENTRY, "health"],
                        "interval": "1s",
                        "retries": 300,
                    },
                    "networks": ["lobehub", *networks],
                },
            },
            "networks": {"lobehub": {}, **{name: {"external": True} for name in networks}},
        }

    async def setup(self, environment: BaseEnvironment) -> None:
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        for server in self.mcp_servers:
            if not server.url:
                raise ValueError(f"MCP server {server.name}: LobeHub takes servers with a URL, not {server.transport}")

        task = self.compose_project(environment)
        main = await self.container(task, "main")
        networks = json.loads(await docker("inspect", "--format", "{{json .NetworkSettings.Networks}}", main))
        # `none` and `host` cannot be shared with another container's networks
        networks = [name for name in networks if name not in ("bridge", "host", "none")]

        self.project = f"{task}-lobehub"
        env = self.lobehub_env()
        password = secrets.token_hex(16)
        file = self.logs_dir / "lobehub-compose.json"
        file.write_text(json.dumps(self.compose(networks, env), indent=2))
        try:
            await docker(
                *("compose", "-p", self.project, "-f", str(file), "up", "--detach", "--wait", "--quiet-pull"),
                env={
                    **env,
                    "POSTGRES_PASSWORD": password,
                    "DATABASE_URL": f"postgresql://postgres:{password}@database:5432/lobehub",
                },
            )
            self.lobehub = await self.container(self.project, "lobehub")
            if SANDBOX in self.tools:
                self.sandbox = Sandbox(environment)
                await self.sandbox.start("docker", "exec", "-i", self.lobehub, *ENTRY, "sandbox")
        except BaseException:
            await self.stop()
            raise

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        request = {
            "instruction": instruction,
            "mcpServers": [{"name": server.name, "url": server.url} for server in self.mcp_servers],
            "model": self.model,
            "provider": self.provider,
            "systemPrompt": self.system_prompt(environment),
            "tools": self.tools,
        }
        try:
            await docker("exec", "-i", self.lobehub, *ENTRY, "run", input=json.dumps(request))
            result = await self.collect(context)
        except BaseException:
            # out of time, too: what the agent did until then is still worth having
            await asyncio.shield(self.finish(context))
            raise
        await self.finish()
        if result["status"] != "done":
            raise RuntimeError(f"LobeHub ended with {result['status']}: {json.dumps(result.get('error'))[:2000]}")

    async def collect(self, context: AgentContext) -> dict[str, Any]:
        result = json.loads(await docker("exec", self.lobehub, *ENTRY, "result"))
        (self.logs_dir / "trajectory.json").write_text(
            json.dumps(result.pop("trajectory"), ensure_ascii=False, indent=2)
        )
        (self.logs_dir / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
        tokens = result.get("tokens") or {}
        context.n_input_tokens = tokens.get("input")
        context.n_output_tokens = tokens.get("output")
        context.cost_usd = result.get("cost")
        return result

    async def finish(self, unfinished: AgentContext | None = None) -> None:
        try:
            if unfinished is not None:
                await self.collect(unfinished)
        except Exception as error:
            self.logger.warning("No trajectory of LobeHub: %s", error)
        finally:
            await self.stop()

    async def stop(self) -> None:
        if self.sandbox:
            await self.sandbox.stop()
        if not self.project:
            return
        file = str(self.logs_dir / "lobehub-compose.json")
        compose = ("compose", "-p", self.project, "-f", file)
        # compose reads the file again; the values no longer matter
        names = {"POSTGRES_PASSWORD": "", "DATABASE_URL": ""}
        try:
            log = await docker(*compose, "logs", "--no-color", "lobehub", env=names)
            (self.logs_dir / "lobehub.log").write_text(log)
        finally:
            await docker(*compose, "down", "--volumes", "--timeout", "2", env=names)

    def system_prompt(self, environment: BaseEnvironment) -> str:
        if not self.system_prompt_path:
            return ""
        return (Path(environment.environment_dir).parent / self.system_prompt_path).read_text()

    @staticmethod
    def compose_project(environment: BaseEnvironment) -> str:
        # as Harbor names the project of a trial
        name = re.sub(r"[^a-z0-9_-]", "-", environment.session_id.lower())
        return name if re.match(r"[a-z0-9]", name) else f"0{name}"

    @staticmethod
    async def container(project: str, service: str) -> str:
        labels = (f"com.docker.compose.project={project}", f"com.docker.compose.service={service}")
        ids = (await docker("ps", "-q", *(arg for label in labels for arg in ("--filter", f"label={label}")))).split()
        if len(ids) != 1:
            raise RuntimeError(
                f"Found {len(ids)} running containers of {service} in {project}. LobeHub needs Harbor's Docker environment."
            )
        return ids[0]
