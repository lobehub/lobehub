from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import tempfile
from pathlib import Path
from typing import Any

from harbor.agents.base import BaseAgent
from harbor.agents.capabilities import AgentCapabilities
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

from .local_system import LocalSystem
from .sandbox import Sandbox

IMAGE = "lobehub/lobehub:latest"
DATABASE_IMAGE = "paradedb/paradedb:latest-pg17"
ENTRY = ("/bin/node", "/app/eval.cjs")
SANDBOX = "lobe-cloud-sandbox"
LOCAL_SYSTEM = "lobe-local-system"
TOOL_MODES = ("agent", "chat", "custom")
SEARCH_MODES = ("auto", "off", "on")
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

    LobeHub joins the networks of the task, so it reaches the MCP servers the task declares, and its
    sandbox is the ``main`` container: commands and files of the agent land there. With ``lobe-local-system``
    in ``tools`` that container is the user's computer instead.

    Options (``--agent-kwarg``):
      account_path        a JSON file with what the user has before the question, relative to the task's folder
      image               the LobeHub image
      max_steps           steps the agent may take: a model answer is one, and the tools it calls are another
      search_mode         built-in web search mode (``off``, ``auto``, or ``on``); omitted keeps LobeHub's default
      system_prompt       inline system prompt text; appended to ``system_prompt_path`` when both are given
      system_prompt_path  a file with the agent's system prompt (absolute path or relative to the task's folder)
      title               the agent's name, which it is told
      tool_mode           tool-resolution mode (``agent``, ``chat``, or ``custom``); ``custom`` loads only ``tools``
      tools               LobeHub's built-in tools to switch on, as a JSON list
    """

    capabilities = AgentCapabilities(atif=True)

    def __init__(
        self,
        *args: Any,
        account_path: str | None = None,
        image: str | None = None,
        max_steps: int | None = None,
        search_mode: str | None = None,
        system_prompt: str | None = None,
        system_prompt_path: str | None = None,
        title: str | None = None,
        tool_mode: str | None = None,
        tools: list[str] | None = None,
        **kwargs: Any,
    ):
        super().__init__(*args, **kwargs)
        if tool_mode is not None and tool_mode not in TOOL_MODES:
            raise ValueError(f"tool_mode must be one of {', '.join(TOOL_MODES)}, got {tool_mode!r}")
        if search_mode is not None and search_mode not in SEARCH_MODES:
            raise ValueError(f"search_mode must be one of {', '.join(SEARCH_MODES)}, got {search_mode!r}")
        self.account_path = account_path
        self.max_steps = max_steps
        self.image = image or os.environ.get("LOBEHUB_IMAGE") or IMAGE
        self.search_mode = search_mode
        self.system_prompt = system_prompt
        self.system_prompt_path = system_prompt_path
        self.title = title
        self.tool_mode = tool_mode
        self.tools = [SANDBOX] if tools is None else tools
        if {SANDBOX, LOCAL_SYSTEM} <= set(self.tools):
            raise ValueError(f"LobeHub works either in {SANDBOX} or with {LOCAL_SYSTEM}")
        if not self.model_name or "/" not in self.model_name:
            raise ValueError("LobeHub needs --model <provider>/<model>, such as deepseek/deepseek-chat")
        self.provider, self.model = self.model_name.split("/", 1)
        self.project: str | None = None
        # Not in logs_dir: Harbor mounts that one in the task's container, where the agent works.
        self.compose_dir = tempfile.TemporaryDirectory(prefix="lobehub-")
        self.compose_file = Path(self.compose_dir.name) / "docker-compose.json"
        self.sandbox: Sandbox | LocalSystem | None = None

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
        switch = {"EVAL_LOCAL_SYSTEM": "1"} if LOCAL_SYSTEM in self.tools else {}
        return settings | switch | self._extra_env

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
        networks = await self.networks(task)

        self.project = f"{task}-lobehub"
        env = self.lobehub_env()
        password = secrets.token_hex(16)
        self.compose_file.write_text(json.dumps(self.compose(networks, env), indent=2))
        try:
            await docker(
                *("compose", "-p", self.project, "-f", str(self.compose_file), "up", "--detach", "--wait", "--quiet-pull"),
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
            elif LOCAL_SYSTEM in self.tools:
                main = await self.container(task, "main")
                self.sandbox = LocalSystem(environment, docker, self.lobehub, main, ENTRY)
                await self.sandbox.start()
        except BaseException:
            await self.stop()
            raise

    def resolve_system_prompt(self, environment: BaseEnvironment) -> str:
        file_prompt = self.task_file(environment, self.system_prompt_path)
        inline_prompt = self.system_prompt or ""
        if file_prompt and inline_prompt:
            return f"{file_prompt.rstrip()}\n\n{inline_prompt.lstrip()}"
        return file_prompt or inline_prompt

    def request(self, instruction: str, environment: BaseEnvironment) -> dict[str, Any]:
        """What ``eval.cjs run`` is asked. An option that was not given is left out: LobeHub takes no null for it."""
        account = self.task_file(environment, self.account_path)
        request = {
            "account": json.loads(account) if account else None,
            "instruction": instruction,
            "maxSteps": self.max_steps,
            "mcpServers": [{"name": server.name, "url": server.url} for server in self.mcp_servers],
            "model": self.model,
            "provider": self.provider,
            "searchMode": self.search_mode,
            "systemPrompt": self.resolve_system_prompt(environment),
            "title": self.title,
            "toolMode": self.tool_mode,
            "tools": self.tools,
        }
        return {key: value for key, value in request.items() if value is not None}

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        request = self.request(instruction, environment)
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
        if (tables := result.pop("tables", None)) is not None:
            (self.logs_dir / "account.json").write_text(json.dumps(tables, ensure_ascii=False, indent=2))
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
        compose = ("compose", "-p", self.project, "-f", str(self.compose_file))
        # compose reads the file again; the values no longer matter
        names = {"POSTGRES_PASSWORD": "", "DATABASE_URL": ""}
        try:
            log = await docker(*compose, "logs", "--no-color", "lobehub", env=names)
            (self.logs_dir / "lobehub.log").write_text(log)
        finally:
            await docker(*compose, "down", "--volumes", "--timeout", "2", env=names)

    @staticmethod
    def task_file(environment: BaseEnvironment, path: str | None) -> str:
        if not path:
            return ""
        target = Path(path).expanduser()
        if not target.is_absolute():
            target = Path(environment.environment_dir).parent / target
        return target.read_text()

    @staticmethod
    def compose_project(environment: BaseEnvironment) -> str:
        # as Harbor names the project of a trial
        name = re.sub(r"[^a-z0-9_-]", "-", environment.session_id.lower())
        return name if re.match(r"[a-z0-9]", name) else f"0{name}"

    @staticmethod
    async def containers(project: str, service: str | None = None) -> list[str]:
        labels = [f"com.docker.compose.project={project}"]
        if service:
            labels.append(f"com.docker.compose.service={service}")
        return (await docker("ps", "-q", *(arg for label in labels for arg in ("--filter", f"label={label}")))).split()

    async def container(self, project: str, service: str) -> str:
        ids = await self.containers(project, service)
        if len(ids) != 1:
            raise RuntimeError(
                f"Found {len(ids)} running containers of {service} in {project}. LobeHub needs Harbor's Docker environment."
            )
        return ids[0]

    async def networks(self, project: str) -> list[str]:
        """Every network of the task: ``main`` may have none, and then its services are still to be reached."""
        await self.container(project, "main")
        found = await docker(
            "inspect", "--format", "{{json .NetworkSettings.Networks}}", *await self.containers(project)
        )
        names = {name for line in found.splitlines() for name in json.loads(line)}
        # Docker's own cannot be shared by name
        return sorted(names - {"bridge", "host", "none"})
