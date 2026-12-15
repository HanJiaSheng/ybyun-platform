# GLM-5.2 自建部署(H200 → 中转 New API)

> 2026-07-02 上线。自建 GLM-5.2 推理服务,接入中转 New API。**仅自建**(用户选 C):qnaigc 已从 channel 3 移除 `z-ai/glm-5.2`,不兜底——H200 挂了 glm-5.2 不可用,其它 14 个模型仍走 qnaigc。

## 架构总览

```
客户(portal / API)
  → 中转 new-api(容器 my-model-hub-new-api,:3001)
     → model "z-ai/glm-5.2" 命中 abilities
        → channel 4 glm-5.2-h200(唯一渠道,priority 10)
            base_url http://DOCKER_BRIDGE_GATEWAY:8000  (compose 网桥网关)
            → 反向 SSH 隧道 → H200 vLLM(glm-5.2)
          (qnaigc channel 3 已不再服务 glm-5.2;不兜底)
```

## 硬件

- **GPU 服务器**;带内 OS `INTERNAL_HOST_IP`(用户 `YOUR_SSH_USER`),带外 BMC `INTERNAL_BMC_IP`。
- 8× NVIDIA H200(每张 ~140GB,共 1.12TB),Ubuntu 22.04,1TB RAM,128 vCPU。
- 两块 NVMe:系统盘 894GB(`/`) + **14TB 数据盘 `/data`**(挂载已写 `/etc/fstab`,权重在此)。
- HuggingFace 被墙 → 权重从 **ModelScope** 拉;H200 → 中转 `YOUR_SERVER_IP` 网络通。

## vLLM(H200 上)

- 容器 `glm52-vllm`,`--restart unless-stopped`(开机自启、崩溃自重启)。
- 参数:`--tensor-parallel-size 8 --gpu-memory-utilization 0.90 --max-model-len 131072 --served-model-name glm-5.2 --enable-prefix-caching --kv-cache-dtype fp8 --enable-auto-tool-choice --tool-call-parser glm45 --reasoning-parser glm45`。KV 缓存走 **FP8**(2026-07-03 上线),实测 **GPU KV cache 598,016 tokens、131K 上下文最大并发 4.56x**(对比 bf16 理论 ~2x 容量);上线用 4 道题对比 bf16 输出无质量退化。`reasoning-parser` 生效:`<think>`→`reasoning_content`(portal 显示"思考中")。⚠️ **GLM-5.2-FP8 原生 tool-calling 不稳**(挂工具冒烟测试不吐干净 tool_call),所以只适合聊天/问答,**不能当 Claude Code / ccswitch 的 agentic 编码后端**。
- 权重 `/data/glm-5.2-fp8`(ModelScope `ZhipuAI/GLM-5.2-FP8`,704GiB,架构 `GlmMoeDsaForCausalLM`,FP8 e4m3)。
- 端口 8000。镜像 `vllm/vllm-openai:latest`(经 `docker.m.daocloud.io` 拉;**别用 `docker.1ms.run`,会卡死**)。
- **冷启动 ~16 分钟**(实测 init engine 906s;DeepGEMM FP8 预热 + 两轮 CUDA graph 捕获是大头),常驻不停。预热期间请求会失败,**glm-5.2 无兜底、不可用**(其它 14 个模型仍走 qnaigc,不受影响)。

### vLLM 运维命令(H200)
```bash
curl -s localhost:8000/health                      # 健康
docker logs --tail 50 glm52-vllm                    # 日志
docker restart glm52-vllm                           # 重启(预热 ~16min)
docker inspect glm52-vllm --format '{{.State.Status}} {{.HostConfig.RestartPolicy.Name}}'
nvidia-smi --query-gpu=index,memory.used,utilization.gpu --format=csv,noheader
```

## 反向 SSH 隧道(H200 → 中转)

- H200 systemd `glm-tunnel.service`(autossh -M 0,`enabled` + `Restart=always`,开机自启、断线重连)。
- `autossh ... -R DOCKER_BRIDGE_GATEWAY:8000:localhost:8000 root@YOUR_SERVER_IP`
- 密钥 `/root/.ssh/YOUR_TUNNEL_KEY`;公钥在中转 `/root/.ssh/authorized_keys`,选项 `restrict,port-forwarding,no-pty`(仅端口转发,不能执行命令)。
- 中转 sshd 配置 `GatewayPorts clientspecified`(允许绑非 loopback)。
- 隧道落在中转的 **compose 网桥网关 `DOCKER_BRIDGE_GATEWAY:8000`**(非公网,仅 docker 内网可达)。

### 隧道运维
```bash
# H200
systemctl status glm-tunnel
tail -f /data/tunnel.log
systemctl restart glm-tunnel
# 中转:确认隧道监听 + 网桥可达
ss -ltnp | grep 8000
```

## New API 渠道(中转)

- 库 `new-api`(MySQL 容器 `my-model-hub-mysql`)。
- channel **id=4 `glm-5.2-h200`**:
  - type=1(OpenAI 兼容),base_url `http://DOCKER_BRIDGE_GATEWAY:8000`
  - model_mapping `{"z-ai/glm-5.2":"glm-5.2"}`(客户端名 → vLLM served-name)
  - priority=10,group `Lite,Pro,Max`,weight 100(qnaigc 已不服务 glm-5.2,**无兜底**)
  - **auto_ban=0**:vLLM 预热/重启时不要被 new-api 自动永久禁用(glm-5.2 无兜底,预热期直接不可用)。
- abilities:`z-ai/glm-5.2` 在 Lite/Pro/Max **仅 ch4**(qnaigc ch3 的 glm-5.2 已从 models + abilities 移除)。

### 中转运维
```bash
DBPWD=<mysql root>   # 见会话/凭据管理,勿入库
DB="docker exec -i -e MYSQL_PWD=$DBPWD my-model-hub-mysql mysql -uroot new-api"
# 渠道状态
$DB -e "SELECT id,name,base_url,priority,auto_ban,status FROM channels WHERE id IN (3,4);"
# 自建用量(ch4 涨 = 走自建 H200)
$DB -e "SELECT id,name,used_quota FROM channels WHERE id IN (3,4);"
# 渠道连通测试(需管理员 access_token + user id)
curl -s localhost:3001/api/channel/test/4 -H "Authorization: <access_token>" -H "New-Api-User: 2"
```

## 验证记录(上线时)

- vLLM health=200,`/v1/models` 返回 `glm-5.2`(131072 上下文),8 卡权重常驻。
- 隧道:new-api 容器经 `DOCKER_BRIDGE_GATEWAY:8000` 调通,channel test 0.4s 成功。
- 端到端:新建 Lite token 调 `z-ai/glm-5.2` → ch4 used_quota 增加、ch3 不动 → 确认走自建。

## portal 聊天接入 + 联网搜索(2026-07-03)

之前 portal `/api/customer/chat` 把所有模型**直连 qnaigc**(`QNAIGC_CHAT_BASE_URL=api.qnaigc.com`),自建 H200 只服务 API 客户、portal 聊天没用它(qnaigc 自己也供应 glm-5.2,所以"能用"但在花 qnaigc 的钱)。已修复:

- `portal/server.js`:`store.meta.gatewayRoutedModels`(默认 `["z-ai/glm-5.2"]`)里的模型走 `http://new-api:3000/v1/chat/completions`(`ensureChatApiKey` 取客户网关 token、自动扣额度、命中 ch4 自建);失败回退 qnaigc 直连。其它模型维持 qnaigc 直连。
- **副作用**:portal 的 glm-5.2 聊天现在**扣用户额度**(原先走 qnaigc 直连免费)——商业正确。
- **时间感知**:portal chat handler **永远注入**当前北京时间(+星期)到 system 消息(所有模型),治"今天几号"答旧日期(此前没注入、靠搜索结果猜会答错,如 7月2)。
- **联网搜索**:portal 用 qnaigc `/v1/search/web` 提示词注入式搜索(对所有模型生效,glm-5.2 经自建通道同样吃搜索上下文)。DDG/Bing 抓取从国内服务器不可行(DDG 反爬 202、Bing 中文 JS 渲染),免费替代待自建 SearXNG。
- 部署:`docker-compose up -d --build portal`(服务器是 v1 `docker-compose`,无 v2 `docker compose`)。
- 端到端实测:portal 日志 `走 new-api 自建通道`,ch4 used_quota 上涨,new-api 侧确认经 ch4 消费。首条请求可能因网关 token 首次创建报 `record not found` → 自动回退 qnaigc,之后稳定走自建。

## glm-proxy:时间感知 + 联网代理(H200 :8001)

vLLM 本身不注入当前时间、不联网,直连 :8000 问"今天几号"会答训练数据里的旧日期(曾答 2024-05-19)。在 H200 上、vLLM 前面加了薄代理 `glm-proxy`(Docker 容器,复用 `vllm/vllm-openai` 镜像跑 `python3 proxy.py`,`--network host`,端口 8001;脚本在仓库 `glm-proxy.py`,部署在 `/data/glm-proxy/proxy.py`):

- **永远注入**实时北京时间(+星期)到 system 消息 → 治时效性("今天""今年""最近"等指代都对)。
- **model 名以 `-search` 结尾、或 body 带 `web_search:true`** → 触发 qnaigc `/v1/search/web` 联网搜索注入(结果+日期一起塞 system),model 改回 `glm-5.2` 转发 vLLM。
- 流式/非流式都透传;`/v1/models` 返回 `glm-5.2` + `glm-5.2-search`。

**用法(直连/ccswitch 改指 :8001)**:base_url `http://INTERNAL_HOST_IP:8001/v1`;model `glm-5.2`(时效性,快)或 `glm-5.2-search`(联网);key 随便填。

**部署**:
```bash
docker run -d --name glm-proxy --restart unless-stopped --network host \
  --entrypoint /usr/bin/python3 \
  -e PORT=8001 -e QNAIGC_KEY=<qnaigc key> -e VLLM_BASE=http://127.0.0.1:8000 \
  -v /data/glm-proxy:/app -w /app vllm/vllm-openai:latest proxy.py
```
实测(2026-07-03):`glm-5.2` 问"今天几号"→"今天是7月3号,星期五";`glm-5.2-search` 问"上海天气"→ 返回实时天气(33℃、阵雨等,prompt 697 token 含搜索结果)。

## 注意

- new-api 跑在容器里,base_url **必须用 compose 网桥网关 `DOCKER_BRIDGE_GATEWAY`,不是 `127.0.0.1`**(容器内的 localhost 是容器自己)。
- ufw 放行规则 `DOCKER_BRIDGE_SUBNET → 8000` 必须保留,否则容器到不了隧道。
- H200 重启后 vLLM 要 ~16min 预热;此期间 **glm-5.2 不可用**(qnaigc 不再兜底);其它模型不受影响。
- 凭据(服务器 root、MySQL root、BMC、隧道)不入仓库,按会话提供、用完即焚。
