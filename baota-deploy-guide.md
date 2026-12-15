# 宝塔服务器部署指南

服务器：

- 系统：宝塔面板 10.0 / Debian 12 / LNMP
- 配置：2 vCPU / 4 GB / 100+ GB
- 公网 IP：YOUR_SERVER_IP

这台机器适合部署模型聚合平台。

## 推荐架构

```text
用户
  -> 域名 HTTPS
  -> 宝塔 Nginx 反向代理
  -> 127.0.0.1:3000
  -> New API
  -> MySQL + Redis
  -> 上游模型供应商
```

宝塔已经占用 80/443，所以 New API 不直接监听 80/443，只监听 3000。

## 1. 上传并安装

原先使用的 PowerShell 上传脚本 `deploy-to-server.ps1` 已停用，且不再随仓库发布。请改用下面第 2 节的手动上传方式。

原脚本会做三件事：

1. 连接服务器。
2. 上传 `my-model-hub` 部署包。
3. 在服务器执行安装脚本。

安装过程中需要输入服务器 root 密码。

安装完成后，服务器上的部署目录是：

```text
/opt/my-model-hub
```

## 2. 如果 PowerShell 脚本上传失败

可以手动执行：

```powershell
scp -r "<你的本地项目路径>" root@YOUR_SERVER_IP:/root/my-model-hub
ssh root@YOUR_SERVER_IP
cd /root/my-model-hub
bash scripts/install-server.sh
```

## 3. 宝塔放行端口

如果你暂时没有域名，需要先在宝塔和服务器安全组放行：

```text
3000
```

然后访问：

```text
http://YOUR_SERVER_IP:3000
```

如果你有域名，更推荐不要公开 3000，只用宝塔反代。

## 4. 宝塔反向代理

宝塔面板中新建网站：

```text
api.yourdomain.com
```

然后设置反向代理：

```text
目标 URL：http://127.0.0.1:3000
发送域名：$host
```

再申请 SSL 证书。

最终访问：

```text
https://api.yourdomain.com
```

API Base URL：

```text
https://api.yourdomain.com/v1
```

## 5. 后台初始化

首次打开后创建管理员账号，然后按顺序配置：

1. 系统设置
2. 渠道
3. 模型
4. 分组
5. 倍率
6. 用户
7. Token
8. 额度

## 6. 常用命令

```bash
cd /opt/my-model-hub
docker compose ps
docker compose logs -f new-api
docker compose restart
bash scripts/backup.sh
bash scripts/update.sh
```

## 7. 重要提醒

- 服务器到期时间很近，正式上线前先续费。
- 部署完成后修改 root 密码。
- 不要复用上游 API Key 和后台密码。
- 正式对外前必须配置 HTTPS。
- 上游 API Key 只填在后台渠道里，不要写进公开文档。

