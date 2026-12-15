# 商业化控制台说明

访问地址：

```text
http://服务器IP:3002
```

服务器当前地址：

```text
http://YOUR_SERVER_IP:3002/
```

登录账号保存在服务器：

```bash
cd /opt/my-model-hub
cat .env | grep PORTAL_ADMIN
```

## 已实现模块

- 管理员后台：运营总览、用户中心、套餐、充值订单、计费用量、后台设置。
- 用户自助前台：用户登录后查看余额、套餐、订单、用量和 API Key。
- 用户中心：创建用户、设置初始密码、查看余额、状态、API Key 数量。
- 充值：用户提交套餐充值申请，管理员审核后入账。
- 套餐：创建套餐，维护价格、额度和分组。
- 计费：记录模型用量并扣减用户余额。
- 订单：查看充值流水。
- 后台设置：平台名称、币种、New API 内部地址、对外 API 地址。
- API Key：用户可自助生成和禁用 Key，完整 Key 只在生成时展示一次。
- API Key 删除：用户删除 Key 后会调用 New API 官方删除接口，网关会立即拒绝该 Key。
- 模型限制：生成 Key 时可选择可用模型，不选择则允许全部模型。
- 上游模型选项：后台设置可维护模型列表；系统也会自动合并 New API 已配置模型。
- 模型对话窗口：用户中心内置聊天窗口，可选择 API Key 和模型发起对话。
- 模型同步：后台可一键从 New API 的模型表和渠道模型列表同步到用户侧。
- 模型搜索：用户生成 Key 和对话窗口都支持搜索/筛选模型。
- 模型折叠：生成 Key 的模型列表默认收起，点击后再展开选择。
- 一键价格配置：后台可把当前 New API 模型批量写入 `ModelRatio`。
- New API 同步：用户生成 API Key 时会同步创建 New API 网关 token，可直接调用 `/v1` 接口。
- 注册：用户可自助注册，默认赠送试用额度。
- 忘记密码：当前 MVP 会生成临时密码，接入邮箱后应改成验证码流程。
- 操作日志：记录创建用户、充值、扣费、设置变更。

## 当前定位

这是商业化 MVP 控制台，独立于 New API 网关运行。

当前数据保存在：

```text
/opt/my-model-hub/portal/data/store.json
```

后续可以升级为 MySQL/PostgreSQL，并和 New API 的用户 token、渠道、日志进一步打通。

## 默认账号

管理员账号在服务器 `.env` 里：

```bash
cd /opt/my-model-hub
cat .env | grep PORTAL_ADMIN
```

测试用户：

```text
demo@example.com
Demo@123456
```

正式上线前请删除测试用户或修改密码。

## API Key 同步

用户在商业控制台生成 API Key 后，系统会：

1. 在 New API 用户表中创建或更新对应用户。
2. 调用 New API 官方 `/api/token/` 接口创建 token。
3. 调用 `/api/token/{id}/key` 获取真实网关 key。
4. 只在页面展示一次完整 key。
5. 用户删除 key 时同步删除 New API token。

客户端使用：

```text
Base URL: http://YOUR_SERVER_IP:3001/v1
Authorization: Bearer 用户生成的 API Key
```

当前 `/v1/models` 已验证能返回 `200`。如果模型列表为空，需要先在 New API 后台配置上游渠道和模型。

## 用户模型对话

用户页面提供「模型对话」窗口：

1. 选择自己的 API Key。
2. 选择模型。
3. 输入消息。
4. Portal 后端代理调用 New API `/v1/chat/completions`。

模型和上游渠道仍然在 New API 后台维护。当前如果未配置对应渠道，会返回类似：

```text
No available channel for model xxx under group default
```

这说明调用链路是通的，只需要去 New API 添加渠道并启用模型。

## 上游模型选项

管理员后台可以在「后台设置」里维护模型列表：

```text
deepseek-chat
deepseek-reasoner
qwen-plus
qwen-max
gpt-4o-mini
claude-3-5-sonnet
```

用户生成 API Key 时可以勾选这些模型。勾选后会同步为 New API token 的模型限制。

也可以直接点击「同步 New API 模型」，系统会从：

- New API `models` 表
- New API `channels.models`

生成用户侧可选模型，并清理掉渠道里没有的手工模型。

## 一键价格配置

管理员后台「后台设置」里有「一键配置模型价格」按钮。它会：

1. 获取当前 New API 可用模型。
2. 根据常见模型前缀生成基础倍率。
3. 合并写入 New API `options.ModelRatio`。

已验证当前服务器同步模型数：173 个。

注意：这是基础倍率模板，正式商用前建议按你的上游真实成本和利润率微调。

## 推荐下一阶段

1. 把商业控制台接入 MySQL。
2. 对接 New API 管理接口，自动创建真实网关 token。
3. 接入支付：支付宝、微信、Stripe。
4. 接入短信/邮箱验证码。
5. 做渠道成本同步和利润报表。
6. 做限流、风控、黑名单和异常报警。
