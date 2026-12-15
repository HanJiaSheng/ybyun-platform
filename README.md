# 盈倍云 AI 模型聚合与商业化平台

盈倍云（ybyun-platform）是一套可私有化部署的 AI 模型聚合与商业化平台。它以 [New API](https://github.com/QuantumNous/new-api) 作为统一的 OpenAI 兼容模型网关，在其之上自研了面向客户的商业门户、管理后台和工具调用网关，覆盖用户注册登录、套餐与充值、支付宝 / 微信支付、订单核算、用量与额度、发票、智能体、知识库、图片 / 视频生成和人工客服等业务。

整体使用 Docker Compose 编排，技术栈为 Node.js（原生 `http` / Express）、MySQL、Redis 和 Nginx。

- 官方项目：[QuantumNous/new-api](https://github.com/QuantumNous/new-api)
- [New API 文档](https://docs.newapi.pro/)

## 架构

`docker-compose.yml` 定义了 6 个服务：

```mermaid
flowchart LR
    U["用户浏览器 / API 客户端"]
    CC["Claude Code / CCSwitch<br/>(Anthropic 兼容)"]

    subgraph compose["Docker Compose · model-hub 网络"]
        P["portal<br/>客户门户 + 业务 API<br/>:3002"]
        A["admin-portal<br/>Nginx 管理后台<br/>:3003"]
        TG["tool-gateway<br/>工具调用网关<br/>:3010（默认仅本机）"]
        N["new-api<br/>模型网关<br/>:3001"]
        M[("mysql<br/>MySQL 8.4")]
        R[("redis<br/>Redis 7")]
    end

    UP["上游模型 / 媒体供应商"]
    PAY["支付宝 / 微信支付"]

    U --> P
    U --> A
    U -->|"OpenAI 兼容 /v1"| N
    CC --> TG
    A -->|"/api/ 反向代理"| P
    P --> N
    P --> M
    N --> M
    N --> R
    TG -->|"模型请求（携带用户 Key）"| N
    TG -->|"内部计费 reserve / settle / refund"| P
    N --> UP
    P -->|"聊天 / 图片 / 视频直连上游"| UP
    P <-->|"下单与回调验签"| PAY
```

| 服务 | 作用 | 默认宿主机端口 |
| --- | --- | --- |
| `new-api` | OpenAI 兼容模型网关，管理渠道、令牌、额度和调用日志 | 3001 |
| `mysql` | New API 与门户统计所使用的数据库 | 不对外暴露（仅绑定 127.0.0.1） |
| `redis` | New API 缓存 | 不对外暴露 |
| `portal` | 自研 Node.js 服务，提供客户门户页面和全部业务 API | 3002 |
| `admin-portal` | Nginx 静态站点，提供管理后台页面，并把 `/api/` 代理到 `portal`，同时屏蔽客户接口 | 3003 |
| `tool-gateway` | 为模型补充 Tool Calling 能力，兼容 OpenAI 与 Anthropic 接口 | 3010（默认仅绑定 127.0.0.1） |

## 核心能力

- **模型聚合网关**：通过 New API 统一接入多个上游模型渠道，对外提供 OpenAI 兼容接口，支持令牌、额度、分组、倍率和日志。
- **客户门户与管理后台**：客户侧包含注册登录、模型广场、在线聊天、用量、套餐、充值、订单、发票、智能体、知识库等页面；管理侧通过独立的 `admin-portal` 入口管理用户、套餐、订单和设置。
- **支付**：`portal/lib/alipay.mjs` 接入支付宝电脑网站支付（`alipay.trade.page.pay`，RSA2 回调验签）；`portal/lib/wechat.mjs` 接入微信支付 V3 Native 扫码支付（请求签名、主动查单、回调验签与解密），另保留易支付（epay）回调入口。
- **预冻结与退款**：图片 / 视频生成任务在提交前冻结相应金额，任务失败、过期或取消时退回冻结金额；对“未获得上游任务 ID 却仍处于冻结”的情况会自动退回。
- **工具计费与对账**：`tool-gateway` 调用可计费工具时先向门户 `reserve` 预留，成功后 `settle`，供应商明确拒绝时 `refund`；终态动作写入持久化 outbox 重试，门户侧通过 `tool-recovery.mjs`、`media-recovery.mjs` 和定时对账任务处理未完成的计费。
- **订单核算**：`portal/lib/order-accounting.mjs` 区分充值资金订单与消费订单，`order-accounting-recovery.mjs` 恢复中断的钱包购套餐流程，`finance-monitor.mjs` 提供财务监控、利润分析和收银明细。
- **套餐与额度**：套餐配置、购买资格、套餐额度账本和网关额度同步（`plan-config.mjs`、`plan-eligibility.mjs`、`package-quota.mjs`、`gateway-quota.mjs`）。
- **工具调用网关**：内置计算器、时间、网页抓取、网页搜索工具，支持多轮工具调用，并提供 `/v1/messages`、`/v1/messages/count_tokens` 供 Claude Code / CCSwitch 使用；启动时校验上游必须经过 New API，避免绕过计费。
- **安全**：scrypt 密码哈希并兼容旧 SHA-256 登录、SSRF 防护的安全抓取（`safe-fetch.mjs`）、内部计费接口共享密钥校验。
- **其他业务**：发票申请与审核、人工客服工单与知识库、文档产物生成（Word / Excel / PPT）、API Key 用量统计。

`portal/lib/` 下共有 25 个业务模块文件（`.mjs`），`portal/server.js` 负责 HTTP 路由与页面服务。

## 目录结构

```text
.
├── docker-compose.yml          # 6 个服务的编排
├── .env.example                # 环境变量模板
├── README.md
├── baota-deploy-guide.md       # 宝塔部署说明
├── commercial-portal-guide.md  # 商业门户说明
├── nginx.example.conf
├── platform-config-checklist.md
├── glm-proxy.py
├── rebuild-portal.sh           # 已停用（DISABLED）
├── portal/                     # 客户门户 + 管理后台 + 业务 API
│   ├── server.js
│   ├── lib/                    # 25 个业务模块
│   ├── public/                 # 前端页面与静态资源
│   ├── test/                   # 43 个测试文件（node:test）
│   ├── nginx-admin.conf        # admin-portal 的 Nginx 配置
│   └── Dockerfile
├── tool-gateway/               # 工具调用网关
│   ├── src/
│   ├── config/
│   ├── test/                   # 15 个测试文件（node:test）
│   └── Dockerfile
├── scripts/                    # 备份、发布守卫、冒烟与检查脚本
├── tools/reconcile-media.py    # 媒体任务只读对账脚本
└── docs/                       # 部署文档、发布记录与设计文档
```

## 本地运行

需要 Docker 与 Docker Compose（v2），或 Node.js 20 及以上用于单独运行和测试门户 / 工具网关。

```bash
cp .env.example .env
# 编辑 .env，替换其中所有 change-this-* 占位值，至少包括：
# MYSQL_ROOT_PASSWORD、SESSION_SECRET、CRYPTO_SECRET、PORTAL_ADMIN_PASSWORD、TOOL_BILLING_INTERNAL_SECRET
docker compose up -d --build
docker compose ps
docker compose logs -f portal
```

启动后默认访问：

```text
New API 网关：   http://127.0.0.1:3001
客户门户：       http://127.0.0.1:3002
管理后台：       http://127.0.0.1:3003
工具调用网关：   http://127.0.0.1:3010
```

首次进入 New API 后创建管理员账号。管理后台的管理员账号来自 `.env` 中的 `PORTAL_ADMIN_EMAIL` 和 `PORTAL_ADMIN_PASSWORD`。

单独运行门户或工具网关（开发调试）：

```bash
cd portal && npm ci && npm start          # 需要可访问的 MySQL，见 MYSQL_* 环境变量
cd tool-gateway && npm ci && npm start
```

> 注意：`scripts/install-server.sh`、`scripts/update.sh` 和 `rebuild-portal.sh` 目前处于停用状态（执行后直接退出），`scripts/publish-release.ps1` 同样已停用。部署请使用上面的 `docker compose` 方式。

## 测试

测试基于 Node.js 内置的 `node:test`，不依赖额外测试框架。

```bash
# 门户测试（portal/test/，43 个测试文件）
cd portal && npm ci && npm test

# 工具调用网关测试（tool-gateway/test/，15 个测试文件）
cd tool-gateway && npm ci && npm test

# 发票模块单测（从仓库根目录运行）
node --test scripts/test-invoice.mjs

# 发布守卫测试（从仓库根目录运行）
python3 -m unittest scripts/test_release_guard.py
```

`scripts/` 下还有若干源码检查脚本，例如 `node scripts/test-qiniu-chat-parameters.js`、`node scripts/test-chat-answer-formatting.js`。`scripts/smoke-test.py` 和 `scripts/test-tool-gateway.js` 是针对已启动服务的冒烟脚本，需要服务在线。

## 服务器要求

推荐：

- Ubuntu 22.04/24.04 或 Debian 12
- 2 核 2G 起步
- 20G 以上磁盘
- 域名一个，建议使用 `api.yourdomain.com`

## 上线配置顺序

1. 创建管理员账号。
2. 修改站点名称、公告、注册策略。
3. 添加上游渠道，例如 OpenAI、DeepSeek、通义、智谱、Claude。
4. 测试每个渠道是否可用。
5. 配置模型倍率和分组。
6. 创建用户或开放注册。
7. 给用户创建 token。
8. 用 `scripts/smoke-test.py` 做一次真实调用。
9. 接入域名和 HTTPS。
10. 开启定时备份。

## 对外接口

客户端通常这样配置：

```text
Base URL: https://api.yourdomain.com/v1
API Key: 你平台创建的 token
```

Python 示例：

```python
from openai import OpenAI

client = OpenAI(
    api_key="你的平台 token",
    base_url="https://api.yourdomain.com/v1",
)

resp = client.chat.completions.create(
    model="deepseek-chat",
    messages=[{"role": "user", "content": "你好"}],
)

print(resp.choices[0].message.content)
```

## 域名反代

建议准备两个域名：

```text
api.yourdomain.com    -> New API 网关
admin.yourdomain.com  -> 商业化控制台
```

宝塔反代：

```text
api.yourdomain.com    -> http://127.0.0.1:3001
admin.yourdomain.com  -> http://127.0.0.1:3002
```

如果使用宝塔或 1Panel，新建网站后添加反向代理即可。

## 备份

执行：

```bash
cd /opt/my-model-hub
bash scripts/backup.sh
```

建议加入 crontab：

```cron
30 3 * * * cd /opt/my-model-hub && bash scripts/backup.sh >/var/log/my-model-hub-backup.log 2>&1
```

## 安全清单

- `.env` 权限保持为 `600`。
- `SESSION_SECRET` 和 `CRYPTO_SECRET` 不要修改，否则可能影响已有会话或加密数据。
- 不要复用后台密码、上游 API Key、用户 token。
- 上游 API Key 不要提交到 Git。
- 对用户 token 设置额度，避免被刷。
- 后台不要长期开放弱密码账号。
- 正式使用前必须接 HTTPS。
- 定期备份数据库和 `.env`。

## Tool Gateway / 工具调用网关

`tool-gateway` 是独立的 OpenAI/Anthropic-compatible 工具调用适配器，用于给 GLM-5.2 增加 Tool Calling / Function Calling 能力。生产环境中它的上游必须是 New API，客户端传入自己的 New API Key；这样工具循环里的每一轮模型请求都会进入同一套鉴权、日志与额度扣减。

服务启动时会校验上游地址；若误配为七牛或模型服务器直连会直接拒绝启动，避免静默绕过计费。`TOOL_GATEWAY_ALLOW_DIRECT_MODEL=true` 仅供隔离环境紧急调试，生产环境禁止启用。

默认本地服务地址：

```text
http://127.0.0.1:3010
```

主要接口：

```text
GET  /health
GET  /v1/models
POST /v1/chat/completions
GET  /tools/list
POST /tools/call
```

Docker Compose 启动：

```bash
docker-compose up -d --build tool-gateway
docker-compose logs --tail 80 tool-gateway
```

不要在 New API 中创建回指 `tool-gateway` 的同模型渠道，否则会形成循环路由。正确链路是：

```text
客户端 -> tool-gateway -> New API -> 模型渠道
```

本地 smoke 示例：

```bash
curl -s http://127.0.0.1:3010/health
curl -s http://127.0.0.1:3010/v1/models
curl -s http://127.0.0.1:3010/tools/call \
  -H "Authorization: Bearer <TOOL_GATEWAY_ADMIN_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"tool":"calculator","arguments":{"expression":"(18+6)/3"}}'
```

`/tools/call` 是运维调试接口，默认禁用，只接受单独配置的管理员 Key；普通用户工具调用必须通过聊天/消息接口完成。

Claude Code / CCSwitch server-side adapter:

```text
Anthropic-compatible base URL:
http://127.0.0.1:3010

Supported endpoints:
POST /v1/messages
POST /v1/messages/count_tokens
```

Recommended client values:

```text
ANTHROPIC_BASE_URL=http://127.0.0.1:3010
ANTHROPIC_API_KEY=<用户在盈倍云创建的 New API Key>
ANTHROPIC_MODEL=claude-3-5-sonnet-20241022
ANTHROPIC_SMALL_FAST_MODEL=claude-3-5-haiku-20241022
```

远程使用时保持 `tool-gateway` 仅绑定服务器本机，并从客户端建立 SSH 隧道：

```bash
ssh -L 3010:127.0.0.1:3010 <server-user>@<server-host>
```

Then point CCSwitch or Claude Code to `http://127.0.0.1:3010`.

CCSwitch 配置：

```text
Provider: Anthropic / Claude
API URL: http://127.0.0.1:3010
API Key: <用户在盈倍云创建的 New API Key>
Model: claude-3-5-sonnet-20241022
Small/Fast Model: claude-3-5-haiku-20241022
```

计费说明：

- `completion_tokens` 已包含隐藏思考 Token，不应再次叠加；
- 模型生成的工具调用参数计入输出 Token；
- 工具结果回传后计入下一轮输入 Token；
- 每一轮模型调用都由 New API 独立记录和扣费；
- 搜索、数据库查询等工具执行本身不是模型 Token，如需收费应另设工具服务费。
