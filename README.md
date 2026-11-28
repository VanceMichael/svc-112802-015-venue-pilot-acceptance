# 文旅软件试点的受控试用与分阶段验收

采购联合体合成了演练项目、空间使用同意、场景反馈和交货证据，资料不含访客或生产系统信息。

## 本地运行

运行环境使用 Node.js 22.23.4。程序只使用 Node.js 标准库。

```shell
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
npm run records -- signoff SG-8
npm run answers --            # 命令行回答志愿者范围、验收资格、馆方义务
npm start                     # 启动只读 HTTP 办理服务（默认 127.0.0.1:8080）
```

检索命令读取对应来源的合成资料，返回原始 JSON 记录。省略最后一个参数可查看该资料类型的全部记录。

- [来源资料字段](docs/records.md)
- [办理服务接口与业务规则口径](docs/service.md)
