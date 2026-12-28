# Starsector MCP 离线试用 · 0.3.0

[源代码与版本](https://github.com/QUXING-cmd/starsector-mcp) · [发行页与校验文件](https://github.com/QUXING-cmd/starsector-mcp/releases/tag/v0.3.0)

使用 Node.js 22.20.0 验收，工程最低要求为 22.14。包内带运行依赖和虚构的 Dawn 样例。请完整解压，保留 node_modules 与 knowledge 的相对路径。只要已经安装 Node.js，使用样例就无需 npm 安装、联网、游戏、JDK 或 Python。

## 先看演示

在解压后的根目录打开 PowerShell，执行以下命令，确认 workshop 的对象和 Java 来源均可用。

```powershell
node --version
node dist/cli/audit.js --config examples/demo.config.json
```

在支持本地 stdio 的客户端中新增一个服务。示例 Codex 配置如下，请替换两个绝对路径。不要让客户端以 npm start 启动协议服务，标准输出要留给 JSON-RPC。

```toml
[mcp_servers.starsector]
command = "node"
args = ["D:/tools/starsector-mcp/dist/mcp/server.js", "--config", "D:/tools/starsector-mcp/examples/demo.config.json"]
```

试着问助手“用 Starsector MCP 查询信标灯。找出使用它的两个槽位、弹体和效果类型，查看声明并引用原文。” 预期能看到 PORT 和 STARBOARD。静态试验数据不说明游戏会加载这个示例。

## 换成本机资料

另存一份 UTF-8 JSON，保持在包外。客户端参数指向这份配置。以下来源均可选，只保留真实存在且愿意开放的目录。

```json
{
  "gameRoot": "D:/games/Starsector",
  "gameScripts": true,
  "expectedGameVersion": "0.98a-RC8",
  "cache": "memory",
  "projects": [
    {"key":"my_mod","root":"D:/work/MyMod","data":true,"javaRoots":["src"]}
  ]
}
```

- gameRoot 读取公开 API ZIP 与本机 data 里的支持文件，gameScripts 额外读取两处原版 Java 脚本。项目的 data 和 javaRoots 分开授权。所有路径相对配置文件解析，也可写绝对路径。
- 如有 schemaVersion 1 的旧知识库，可加 legacyKnowledge 指向其根目录。客户端可以将所查片段提供给模型。请只接入信任的本地资料。
- 首次 ss_status 返回时可能仍在构建。检查 data.state 与 java.state。无游戏时直接查询 API 会提示 unavailable，内置专题仍可用。按 source 限定来源处理重名。遇到 stale 请重建或重启。

## 生涯与版本对比

试问“从 DawnOffer 追查触发器、付款条件和奖励值，给出文件与行号”。用 ss_campaign 查来源 workshop，再用 ss_compare 比较 dawn_start 和 dawn_offer 两条规则。详见包内 docs/campaign.md。样例仅供静态查询，不是可安装的生涯任务。

## 工程体检

自建样例可通过 ss_validate 检查 workshop 来源。把武器的 recordId 传给 ss_impact 可追踪改动影响。ss_diagnose 需要单独登记日志路径才会出现。详情见包内 docs/diagnostics.md。

## 可选缓存和卸载

默认 memory 不保留磁盘索引。显式设置 cache 为 user-local，重启客户端，然后按需运行维护命令。缓存可能含本机源码声明和数据表内容，仅供本机使用。

```powershell
node dist/cli/rebuild.js --config D:/work/starsector.config.json
node dist/cli/rebuild.js --config D:/work/starsector.config.json --force
```

普通重建按内容复用解析结果，--force 忽略旧结果。成功发布后，服务在下次调用时检测切换。单独改动资料不会自动重建。配置变化请重启。损坏或中断后先运行对账，修复源文件再强制重建。Windows 缓存位于 %LOCALAPPDATA% 下 starsector-mcp 的配置分目录。

卸载时先取消客户端注册并退出对应服务，移除解压目录。需要清理缓存时只处理本工具的缓存目录。移除工具不影响 Mod 和存档。第三方清单见包内 THIRD_PARTY.json，各组件附有许可文件。本项目采用 MIT 许可。详见包内 LICENSE 和 NOTICE.md。
