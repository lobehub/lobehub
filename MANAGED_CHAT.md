# hyx-chat.com 的账号和聊天额度

## Vercel 项目配置

在预览部署测试后，把同一套设置加到 Production 并部署代码。预览可连接独立的测试 PostgreSQL 数据库。Vercel 构建正常执行 LobeHub 的数据库迁移时会创建额度表。

| 环境变量            | 值                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------- |
| `HYX_MANAGED_CHAT`  | `1`                                                                                |
| `HYX_CHAT_API_KEY`  | 你的 OpenAI 或 OpenAI 兼容服务密钥。变量类型选 Secret                              |
| `HYX_CHAT_MODELS`   | 用英文逗号分隔的模型 ID。第一个是新聊天的默认模型                                  |
| `HYX_CHAT_BASE_URL` | 可选。兼容服务提供的 API 地址，通常以 `/v1` 结尾。默认 `https://api.openai.com/v1` |

托管模式的用户可以用已有账号登录。注册路径和首次登录创建账号的请求会被拒绝。新建账号通过下面的命令完成。已有账号的初始可用次数为 0，给需要继续聊天的账号设置额度即可。

请将原有共享模型密钥迁到 `HYX_CHAT_API_KEY`。如果现有助手选用了白名单以外的模型，到聊天界面重新选择允许的模型。

## 建号和调整次数

从仓库根目录运行。先安装仓库依赖，用本地环境变量文件提供站点的 `DATABASE_URL`。对于使用默认 Neon 驱动以外的数据库，沿用站点的 `DATABASE_DRIVER` 设置。保持该文件及数据库连接串私有。

```powershell
pnpm exec tsx --env-file=.env.local scripts/managedChat/index.ts create user@example.com 100
pnpm exec tsx --env-file=.env.local scripts/managedChat/index.ts set user@example.com 50
pnpm exec tsx --env-file=.env.local scripts/managedChat/index.ts list
```

`create` 输出一次随机初始密码。用户用邮箱和初始密码登录。如果站点开启了登录前邮箱验证，仍需完成站点的验证流程。`set` 将指定账号的剩余次数改为给定值，设为 0 即暂停该账号的模型调用。

每次通过模型和余额校验的上游生成请求计 1 次。重新生成以及自动标题等确实调用了模型的操作也会消耗次数。每一步模型调用单独扣次，发往上游的请求即使报错也计入。余额用完后由管理员补充。托管模式只提供聊天和结构化生成，图片生成、语音等模型功能需要单独配置后端策略。
