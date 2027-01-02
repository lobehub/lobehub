# lobehub

Run LobeHub in agent evaluations. The package holds a [Harbor](https://harborframework.com) agent:

```bash
uv tool install harbor --with lobehub

export DEEPSEEK_API_KEY=...
harbor run --path <task> --agent lobehub:Agent --model deepseek/deepseek-v4-flash
```

Nothing has to be set up beforehand. For each trial the agent starts LobeHub and a database from their
Docker images beside the task, asks the task's question, saves the trajectory (ATIF), and removes
both again.

- **MCP servers**: the ones in the task's `[[environment.mcp_servers]]` are connected to the agent. They need
  a URL; stdio servers are not supported.
- **Sandbox**: LobeHub's cloud sandbox is the task's `main` container. Commands run there and files stay
  there, where the verifier finds them.
- **Local system**: `--agent-kwarg 'tools=["lobe-local-system"]'` makes the `main` container the user's computer
  instead. LobeHub's local-system tools, the ones of the desktop app and `lh`, run in that container and bring
  their own Node, so the task's image needs nothing. There is no `lh`, login or device gateway in between, and no
  sandbox to fall back to. Images the agent reads are not shown to the model.
- **Model**: `--model <provider>/<model>`, with LobeHub's own variables for the provider, such as
  `DEEPSEEK_API_KEY` and `DEEPSEEK_MODEL_LIST`, or `AWS_*` and `ENABLED_AWS_BEDROCK=1` for `bedrock`. A model that LobeHub does not know has to be described in
  `<PROVIDER>_MODEL_LIST`, or it gets no tools: `+my-model=My Model<128000:fc:reasoning>`.
- **Requirements**: Harbor's Docker environment, and a LobeHub image that has `/app/eval.cjs`.

## Options

| `--agent-kwarg`           | Default                   | Meaning                                                                              |
| ------------------------- | ------------------------- | ------------------------------------------------------------------------------------ |
| `image=<image>`           | `lobehub/lobehub:latest`  | The LobeHub to evaluate. `LOBEHUB_IMAGE` sets it as well.                            |
| `system_prompt=<text>`    | none                      | Inline system prompt text; appended to `system_prompt_path` when both are given.     |
| `system_prompt_path=<..>` | none                      | A file with the agent's system prompt (absolute path or relative to the task).       |
| `max_steps=<number>`      | no limit                  | Steps the agent may take: a model answer is one, and the tools it calls are another. |
| `account_path=<..>`       | none                      | A JSON file with what the user already has, in the task's folder. See below.         |
| `title=<name>`            | `Lobe AI`                 | The agent's name, which it is told.                                                  |
| `tool_mode=<mode>`        | LobeHub default (`agent`) | `agent`, `chat`, or `custom` (`custom` loads only `tools` and the task's MCPs).      |
| `search_mode=<mode>`      | LobeHub default (`auto`)  | Built-in web search mode: `off`, `auto`, or `on`.                                    |
| `tools=<JSON list>`       | `["lobe-cloud-sandbox"]`  | LobeHub's built-in tools to switch on, by identifier.                                |

`--agent-env NAME=value` sets any other variable of LobeHub, for example `DEEPSEEK_PROXY_URL`. Two are only for
evaluations:

- `EVAL_CLOCK_OFFSET`: seconds that LobeHub and its database run ahead of the real time, negative for the past.
  Use it when a task takes place on a given date. Timers and TLS keep the real time.
- `EVAL_API_KEY`: the API key of the account (`sk-lh-` and 16 letters or digits), for a task that calls LobeHub
  itself. LobeHub is `http://lobehub:3210` in the networks of the task. Without it a key is made up.

## What the user already has

```json
{
  "files": { "plan.md": "# Plan" },
  "models": { "anthropic": ["claude-opus-5-6"] },
  "tables": {
    "agents": [{ "id": "agt_mail", "title": "Mail", "systemRole": "You sort mail." }],
    "tasks": []
  }
}
```

- `tables`: rows of LobeHub's own tables, by the names in `packages/database/src/schemas`. They keep their ids.
  `$USER` and `$AGENT` stand for the account and the agent under test. A table or column that LobeHub does not have
  stops the run. The same tables are in `account.json` after the run, so name one with an empty list to only read it.
- `models`: the models of the user, by provider. All others are switched off, except for the run itself.
- `files`: files in the space of the agent under test.

## Other harnesses

The image does the work, so another harness needs only Docker. `serve` needs a PostgreSQL with `pgvector` and
`pg_search` in `DATABASE_URL`, and makes up everything else that is not set.

```bash
docker run -d --name lobehub -e DATABASE_URL -e DEEPSEEK_API_KEY lobehub/lobehub /app/eval.cjs serve
until docker exec lobehub /bin/node /app/eval.cjs health; do sleep 1; done

echo '{"provider":"deepseek","model":"deepseek-v4-flash","instruction":"Hello","mcpServers":[],"tools":[]}' |
  docker exec -i lobehub /bin/node /app/eval.cjs run
docker exec lobehub /bin/node /app/eval.cjs result # status, tokens and the trajectory as JSON
```

`eval.cjs sandbox` hands the commands of the sandbox to the harness over stdio; `src/lobehub/sandbox.py` is the
other end of it.

For local-system, start `serve` with `EVAL_LOCAL_SYSTEM=1`. `eval.cjs local-system-runtime` prints a folder to copy
into the task's container, and `eval.cjs local-system` passes on the calls that the program in it answers;
`src/lobehub/local_system.py` connects the two.
