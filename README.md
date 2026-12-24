# Aieyra With

Windows 桌面工作台。和 Eyra 对话、查询信息、生成图片，也可以在桌面版里授权访问自己的项目，在画布上整理作品。

[下载 Windows x64 安装程序](https://github.com/jiangshanyao2200-hue/Aieyra-With/releases/latest) · [查看代码许可](LICENSE) · [品牌、素材与第三方声明](NOTICE.md)

## 安装和更新

在 Releases 里下载 Setup.exe 和 SHA256SUMS.txt。在 PowerShell 中运行 `Get-FileHash .\文件名.exe -Algorithm SHA256`，核对结果后启动安装。登录后，官方客户端通过 HTTPS 检查增量更新。客户端校验 Ed25519 签名、版本、有效期和各文件的 SHA-256。需要更换安装基线时请使用 Releases 中的新安装包。

## 从源代码构建

使用 Windows x64、Node.js 24、npm、Go 1.26.12 或更高版本和 Windows 自带的 .NET Framework 4.x 编译器。在项目根目录运行下列命令。

```powershell
npm ci
npm run build
npm test
npm start
```

运行 `npm run web` 可以在本机浏览器打开工作台。运行 `npm run dist` 会在 dist 目录生成 Windows 安装包。首次构建需要下载 npm、Go 和 Electron 依赖。云端模型和在线账号服务需要登录，服务端与发布凭据不随客户端分发。

## 目录

- `app` 管理 Electron 窗口、权限、桌面桥接和更新验签。
- `host` 提供本机 Go 服务、存储和请求转发。
- `ui` 包含桌面工作台和画布。 `shared` 是此版本实际使用的共享前端源码及静态资源。
- `installer`、`tools` 和 `tests` 包含安装器、构建脚本和测试。

如果自行维护分支，请配置自己的更新公钥和服务。提交问题前请移除对话、个人路径、登录凭据和项目文件。
